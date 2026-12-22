// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Base} from "./Base.t.sol";
import {FloorSweeper, IFlashLender} from "../src/periphery/FloorSweeper.sol";
import {IWETH} from "../src/interfaces/IFloorGuard.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {MockWETH} from "./mocks/MockWETH.sol";
import {MockRestrictedNFT} from "./mocks/MockRestrictedNFT.sol";
import {BuybackEngine} from "../src/BuybackEngine.sol";

/// @dev Lends what it holds for the length of a call, the way Morpho Blue does.
contract MockLender is IFlashLender {
    MockWETH public immutable weth;

    constructor(MockWETH weth_) {
        weth = weth_;
    }

    function flashLoan(address token, uint256 assets, bytes calldata data) external {
        require(token == address(weth));
        weth.transfer(msg.sender, assets);
        FloorSweeper(payable(msg.sender)).onMorphoFlashLoan(assets, data);
        weth.transferFrom(msg.sender, address(this), assets);
    }
}

/// @dev One listing at a time, paid in ETH and allowed by the restricted collection, like OpenSea.
contract MockMarket {
    error WrongPrice();

    function buy(IERC721 nft, uint256 tokenId, address payable seller, uint256 price, address to)
        external
        payable
    {
        if (msg.value != price) revert WrongPrice();
        nft.transferFrom(seller, to, tokenId);
        (bool ok,) = seller.call{value: price}("");
        require(ok);
    }

    function keep() external payable {}

    function buyBundle(IERC721 nft, uint256 first, uint256 count, address seller, address to)
        external
        payable
    {
        for (uint256 i; i < count; ++i) {
            nft.transferFrom(seller, to, first + i);
        }
    }
}

contract FloorSweeperTest is Base {
    MockWETH internal weth;
    MockLender internal lender;
    MockMarket internal market;
    MockRestrictedNFT internal art;
    FloorSweeper internal sweeper;
    address internal team = makeAddr("team");

    function setUp() public override {
        super.setUp();
        weth = new MockWETH();
        lender = new MockLender(weth);
        market = new MockMarket();
        sweeper = new FloorSweeper(address(engine), IWETH(address(weth)), lender);
        weth.deposit{value: 100 ether}();
        weth.transfer(address(lender), 100 ether);

        art = new MockRestrictedNFT(team);
        vm.startPrank(team);
        art.allow(address(market), true);
        engine.configureBid(address(art), 1 ether, 3 ether, 1_000, 1_500, true);
        vm.stopPrank();
        treasury.deposit{value: 10 ether}(address(art));
        _climbToBase(address(art));
        art.mint(alice, 1);
        vm.prank(alice);
        art.setApprovalForAll(address(market), true);
    }

    function _listing(uint256 price) internal view returns (FloorSweeper.Purchase memory) {
        return FloorSweeper.Purchase({
            collection: address(art),
            tokenId: 1,
            market: address(market),
            cost: price,
            data: abi.encodeCall(
                MockMarket.buy, (IERC721(address(art)), 1, payable(alice), price, address(sweeper))
            )
        });
    }

    /// Someone with no ETH at all sweeps a listing below the bid and keeps the difference.
    function test_sweep_withoutCapital() public {
        address nobody = makeAddr("nobody");
        uint256 before = alice.balance;
        vm.prank(nobody);
        uint256 profit = sweeper.sweep(_listing(0.95 ether), 0.05 ether);
        assertEq(profit, 0.05 ether);
        assertEq(nobody.balance, 0.05 ether);
        assertEq(alice.balance - before, 0.95 ether); // the lister got their price
        assertEq(art.ownerOf(1), address(vault));
        assertEq(weth.balanceOf(address(lender)), 100 ether);
        assertEq(weth.allowance(address(sweeper), address(lender)), 0);
        _isEmpty();
    }

    function test_sweep_withOwnEthAndWithPartOfIt() public {
        vm.prank(bob);
        uint256 profit = sweeper.sweep{value: 5 ether}(_listing(0.9 ether), 0);
        assertEq(profit, 0.1 ether);
        assertEq(bob.balance, 1_000.1 ether); // all of it came back with the profit
        _isEmpty();

        art.mint(alice, 2);
        FloorSweeper.Purchase memory p = _listing(0.8 ether);
        p.tokenId = 2;
        p.data = abi.encodeCall(
            MockMarket.buy, (IERC721(address(art)), 2, payable(alice), 0.8 ether, address(sweeper))
        );
        vm.prank(bob);
        assertEq(sweeper.sweep{value: 0.3 ether}(p, 0), 0.05 ether); // the bid is 0.85 after one sale
        assertEq(bob.balance, 1_000.15 ether);
        _isEmpty();
    }

    /// Until the bid reaches the listing the sweep does not pay, and nothing happens.
    function test_sweep_waitsForTheBidToReachTheListing() public {
        FloorSweeper.Purchase memory p = _listing(1.15 ether);
        vm.expectRevert(); // the loan cannot be repaid
        sweeper.sweep(p, 0);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(FloorSweeper.Unprofitable.selector, 0, 0));
        sweeper.sweep{value: 2 ether}(p, 0);

        skip(2 days); // the bid has climbed to 1.2 ETH
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(FloorSweeper.Unprofitable.selector, 0.05 ether, 0.06 ether));
        sweeper.sweep{value: 2 ether}(p, 0.06 ether);
        vm.prank(bob);
        assertEq(sweeper.sweep(p, 0.05 ether), 0.05 ether);
    }

    function test_sweep_failures() public {
        FloorSweeper.Purchase memory p = _listing(0.9 ether);
        p.data = abi.encodeCall(MockMarket.keep, ()); // takes the money and delivers nothing
        vm.expectRevert(FloorSweeper.NotReceived.selector);
        sweeper.sweep(p, 0);

        p = _listing(0.9 ether);
        p.cost = 0.8 ether; // the marketplace's own error comes through
        vm.expectRevert(MockMarket.WrongPrice.selector);
        sweeper.sweep(p, 0);

        vm.expectRevert(FloorSweeper.NotLender.selector);
        sweeper.onMorphoFlashLoan(1 ether, abi.encode(p));

        FloorSweeper plain = new FloorSweeper(address(engine), IWETH(address(weth)), IFlashLender(address(0)));
        vm.expectRevert(FloorSweeper.NoLender.selector);
        plain.sweep(_listing(0.9 ether), 0);
    }

    /// An order for more than one NFT would leave the others behind for whoever calls next.
    function test_sweep_refusesABundle() public {
        art.mint(alice, 2);
        FloorSweeper.Purchase memory p = _listing(0.5 ether);
        p.data = abi.encodeCall(MockMarket.buyBundle, (IERC721(address(art)), 1, 2, alice, address(sweeper)));
        vm.expectRevert(FloorSweeper.MoreThanOneNft.selector);
        sweeper.sweep(p, 0);
        p.data = abi.encodeCall(MockMarket.buyBundle, (IERC721(address(art)), 1, 1, alice, address(sweeper)));
        sweeper.sweep(p, 0);
        assertEq(art.balanceOf(address(sweeper)), 0);
    }

    /// Listing one's own token and sweeping it pays no more than selling it into the bid directly.
    function test_sweepingOnesOwnListingGainsNothing() public {
        uint256 bid = engine.currentBid(address(art));
        uint256 before = alice.balance;
        vm.prank(alice);
        sweeper.sweep(_listing(0.6 ether), 0);
        assertEq(alice.balance - before, bid);
    }

    function _isEmpty() internal view {
        assertEq(address(sweeper).balance, 0);
        assertEq(weth.balanceOf(address(sweeper)), 0);
    }

    receive() external payable {}
}
