// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Base} from "./Base.t.sol";
import {FloorPledge} from "../src/FloorPledge.sol";
import {FloorPledgeFactory} from "../src/FloorPledgeFactory.sol";
import {IWETH, ITreasury} from "../src/interfaces/IFloorGuard.sol";
import {MockWETH} from "./mocks/MockWETH.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

contract USD is ERC20("USD", "USD") {
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev Pays out the way many mint contracts do: with `transfer`, which gives 2,300 gas.
contract OldMintContract {
    function payOut(address payable to) external payable {
        to.transfer(address(this).balance);
    }
}

/// @dev A project wallet that refuses ETH until told otherwise, and can try to re-enter.
contract PickyProject {
    bool public accepts;
    FloorPledge public target;

    function set(bool accepts_, FloorPledge target_) external {
        accepts = accepts_;
        target = target_;
    }

    function create(FloorPledgeFactory factory, address collection, uint16 bps)
        external
        returns (FloorPledge)
    {
        return factory.create(collection, bps, 0);
    }

    function withdraw(FloorPledge pledge, address payable to) external {
        pledge.withdraw(to);
    }

    receive() external payable {
        if (!accepts) revert();
        if (address(target) != address(0)) target.setPledge(10_000);
    }
}

/// @dev Like Blur's pool: a wrapped ETH that nobody but its holder can move, and only by taking the ETH out.
contract MarketPool {
    mapping(address => uint256) public balanceOf;

    function depositFor(address account) external payable {
        balanceOf[account] += msg.value;
    }

    function withdraw(uint256 amount) external {
        balanceOf[msg.sender] -= amount;
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok);
    }
}

/// @dev A "wrapper" that tries everything a pledge can do while the pledge is calling it.
contract HostileWrapper {
    FloorPledge internal immutable target;
    uint256 public refused;

    constructor(FloorPledge target_) {
        target = target_;
    }

    function balanceOf(address) external pure returns (uint256) {
        return 1 ether;
    }

    function withdraw(uint256) external {
        bytes[6] memory calls = [
            abi.encodeCall(target.flush, ()),
            abi.encodeCall(target.unwrap, (IWETH(address(this)))),
            abi.encodeCall(target.setPledge, (1)),
            abi.encodeCall(target.lockPledge, (type(uint40).max)),
            abi.encodeCall(target.withdraw, (payable(address(this)))),
            abi.encodeCall(target.transferProject, (address(this)))
        ];
        for (uint256 i; i < calls.length; ++i) {
            (bool ok,) = address(target).call(calls[i]);
            if (!ok) ++refused;
        }
    }
}

contract FloorPledgeTest is Base {
    MockWETH internal weth;
    FloorPledgeFactory internal factory;
    FloorPledge internal pledge;
    address internal team = makeAddr("team");

    function setUp() public override {
        super.setUp();
        weth = new MockWETH();
        factory = new FloorPledgeFactory(treasury, IWETH(address(weth)));
        vm.prank(team);
        pledge = factory.create(address(nft), 5_000, 0); // half to the floor
        vm.deal(address(this), 1_000 ether);
    }

    function _send(uint256 amount) internal {
        (bool ok,) = address(pledge).call{value: amount}("");
        assertTrue(ok);
    }

    function _sendWrapped(uint256 amount) internal {
        weth.deposit{value: amount}();
        weth.transfer(address(pledge), amount);
    }

    /// Listings pay in ETH and accepted offers in WETH; both are split and end up as ETH.
    function test_flush_splitsEthAndWethBetweenFloorAndProject() public {
        _send(3 ether);
        _sendWrapped(1 ether);
        (uint256 floorPart, uint256 projectPart) = pledge.pending();
        assertEq(floorPart, 2 ether);
        assertEq(projectPart, 2 ether);

        vm.prank(carol); // anyone
        pledge.flush();
        assertEq(treasury.budgetOf(address(nft)), 2 ether);
        assertEq(team.balance, 2 ether);
        assertEq(address(pledge).balance, 0);
        assertEq(weth.balanceOf(address(pledge)), 0);
        assertEq(pledge.totalToFloor(), 2 ether);
        assertEq(pledge.totalToProject(), 2 ether);

        pledge.flush(); // nothing new: nothing happens
        assertEq(treasury.budgetOf(address(nft)), 2 ether);
    }

    /// The pledged share is buyback budget as it stands, even when the project also takes a part of
    /// FloorGuard's own fees.
    function test_flush_isNotCutByTheProjectShareOfFees() public {
        vm.prank(gov);
        treasury.setProjectShare(address(nft), team, 5_000);
        _send(1 ether);
        pledge.flush();
        assertEq(treasury.budgetOf(address(nft)), 0.5 ether);
        assertEq(treasury.owedTo(team), 0);
    }

    /// A pledge must accept money from contracts that send it with 2,300 gas, on the first payment too.
    function test_receivesFromAContractThatUsesTransfer() public {
        OldMintContract mint = new OldMintContract();
        vm.cool(address(pledge));
        mint.payOut{value: 2 ether}(payable(address(pledge)));
        assertEq(address(pledge).balance, 2 ether);
    }

    function test_raisingAppliesAtOnce_andSplitsWhatIsHereUnderTheOldPledge() public {
        _send(1 ether);
        vm.prank(team);
        pledge.setPledge(10_000);
        assertEq(treasury.budgetOf(address(nft)), 0.5 ether);
        assertEq(pledge.pledgeBps(), 10_000);
        _send(1 ether);
        pledge.flush();
        assertEq(treasury.budgetOf(address(nft)), 1.5 ether);
    }

    function test_loweringWaitsOutItsNotice() public {
        vm.prank(team);
        pledge.setPledge(1_000);
        assertEq(pledge.pledgeBps(), 5_000);
        skip(30 days - 1);
        _send(1 ether);
        pledge.flush();
        assertEq(treasury.budgetOf(address(nft)), 0.5 ether);
        assertEq(pledge.pledgeBps(), 5_000);

        // This ETH arrives under the old pledge. That the notice ends before anyone sends it on does not
        // make the project's part of it any larger.
        _send(1 ether);
        skip(1);
        (uint256 toFloor,) = pledge.pending();
        assertEq(toFloor, 0.5 ether);
        pledge.flush();
        assertEq(treasury.budgetOf(address(nft)), 1 ether);

        assertEq(pledge.pledgeBps(), 1_000);
        assertEq(pledge.nextPledgeAt(), 0);
        _send(1 ether);
        pledge.flush();
        assertEq(treasury.budgetOf(address(nft)), 1.1 ether);
        // from the lower pledge, going back up is immediate again
        vm.prank(team);
        pledge.setPledge(2_000);
        assertEq(pledge.pledgeBps(), 2_000);
        skip(365 days);
        assertEq(pledge.pledgeBps(), 2_000);
    }

    function test_anAnnouncedLoweringCanBeTakenBack() public {
        vm.startPrank(team);
        pledge.setPledge(1_000);
        pledge.setPledge(5_000);
        assertEq(pledge.nextPledgeAt(), 0);
        skip(60 days);
        assertEq(pledge.pledgeBps(), 5_000);

        pledge.setPledge(1_000);
        pledge.lockPledge(uint40(block.timestamp + 365 days)); // a lock takes it back too
        assertEq(pledge.nextPledgeAt(), 0);
        skip(60 days);
        assertEq(pledge.pledgeBps(), 5_000);
        vm.stopPrank();
    }

    /// A lock after the notice is over keeps the lower pledge, and what is waiting is split under the old
    /// one first.
    function test_lockingAfterTheNoticeKeepsTheLowerPledge() public {
        vm.prank(team);
        pledge.setPledge(1_000);
        _send(1 ether);
        skip(30 days);
        vm.prank(team);
        pledge.lockPledge(type(uint40).max);
        assertEq(treasury.budgetOf(address(nft)), 0.5 ether);
        assertEq(pledge.pledgeBps(), 1_000);
    }

    function test_lockedPledgeCanOnlyGoUp() public {
        vm.startPrank(team);
        uint40 until = uint40(block.timestamp + 365 days);
        pledge.lockPledge(until);
        vm.expectRevert(abi.encodeWithSelector(FloorPledge.Locked.selector, until));
        pledge.setPledge(4_999);
        pledge.setPledge(6_000);
        assertEq(pledge.pledgeBps(), 6_000);
        vm.expectRevert(FloorPledge.InvalidLock.selector);
        pledge.lockPledge(until); // never shorter, and not the same again
        pledge.lockPledge(type(uint40).max);
        skip(3_650 days);
        vm.expectRevert(abi.encodeWithSelector(FloorPledge.Locked.selector, type(uint40).max));
        pledge.setPledge(1);
        vm.stopPrank();
    }

    function test_lockAtCreation() public {
        uint40 until = uint40(block.timestamp + 180 days);
        vm.prank(team);
        FloorPledge locked = factory.create(address(nft), 3_000, until);
        assertEq(locked.lockedUntil(), until);
        vm.prank(team);
        vm.expectRevert(abi.encodeWithSelector(FloorPledge.Locked.selector, until));
        locked.setPledge(0);
    }

    /// A project wallet that cannot take ETH never holds up the floor's share.
    function test_projectThatRefusesEthDoesNotBlockTheFloor() public {
        PickyProject picky = new PickyProject();
        pledge = picky.create(factory, address(nft), 4_000);
        _send(1 ether);
        pledge.flush();
        assertEq(treasury.budgetOf(address(nft)), 0.4 ether);
        assertEq(pledge.owedToProject(), 0.6 ether);

        _send(1 ether);
        pledge.flush();
        assertEq(treasury.budgetOf(address(nft)), 0.8 ether);
        assertEq(pledge.owedToProject(), 1.2 ether);

        picky.withdraw(pledge, payable(bob));
        assertEq(bob.balance, 1_001.2 ether);
        assertEq(pledge.owedToProject(), 0);
        vm.expectRevert(FloorPledge.NothingOwed.selector);
        picky.withdraw(pledge, payable(bob));

        _send(1 ether);
        picky.set(true, FloorPledge(payable(address(0)))); // it can take ETH now
        pledge.flush();
        assertEq(address(picky).balance, 0.6 ether);
    }

    /// Re-entering from the payout fails, and only costs the project its automatic payout.
    function test_projectCannotReenter() public {
        PickyProject picky = new PickyProject();
        pledge = picky.create(factory, address(nft), 4_000);
        picky.set(true, pledge);
        _send(1 ether);
        pledge.flush();
        assertEq(pledge.pledgeBps(), 4_000);
        assertEq(pledge.owedToProject(), 0.6 ether);
        assertEq(treasury.budgetOf(address(nft)), 0.4 ether);
    }

    function test_handingOverTheProjectSideTakesTwoSteps() public {
        vm.prank(team);
        pledge.transferProject(bob);
        assertEq(pledge.project(), team);
        vm.prank(carol);
        vm.expectRevert(FloorPledge.NotProject.selector);
        pledge.acceptProject();
        vm.prank(bob);
        pledge.acceptProject();
        assertEq(pledge.project(), bob);
        vm.prank(team);
        vm.expectRevert(FloorPledge.NotProject.selector);
        pledge.setPledge(6_000);
    }

    function test_onlyTheProjectControlsIt() public {
        vm.startPrank(alice);
        vm.expectRevert(FloorPledge.NotProject.selector);
        pledge.setPledge(6_000);
        vm.expectRevert(FloorPledge.NotProject.selector);
        pledge.lockPledge(type(uint40).max);
        vm.expectRevert(FloorPledge.NotProject.selector);
        pledge.transferProject(alice);
        vm.expectRevert(FloorPledge.NotProject.selector);
        pledge.withdraw(payable(alice));
        vm.expectRevert(FloorPledge.NotProject.selector);
        pledge.rescueToken(IERC20(address(1)));
        vm.expectRevert(FloorPledge.NotProject.selector);
        pledge.rescueNft(IERC721(address(nft)), 1);
        vm.stopPrank();
    }

    /// Other tokens go to the project; wrapped ETH cannot take that way round the pledge. An ERC-721
    /// transfer and an ERC-20 transfer are the same call, so the NFT door is shut for it too.
    function test_rescue() public {
        USD usd = new USD();
        usd.mint(address(pledge), 100);
        nft.mint(address(pledge), 77);
        _sendWrapped(1 ether);
        vm.startPrank(team);
        pledge.rescueToken(usd);
        assertEq(usd.balanceOf(team), 100);
        pledge.rescueNft(nft, 77);
        assertEq(nft.ownerOf(77), team);
        vm.expectRevert(FloorPledge.WethIsPledged.selector);
        pledge.rescueToken(IERC20(address(weth)));
        vm.expectRevert(FloorPledge.WethIsPledged.selector);
        pledge.rescueNft(IERC721(address(weth)), 1 ether);
        vm.stopPrank();
        pledge.flush();
        assertEq(treasury.budgetOf(address(nft)), 0.5 ether);
    }

    /// A pledge named as the recipient of a project's share of FloorGuard's own fees collects it.
    function test_flush_collectsAProjectShare() public {
        vm.prank(gov);
        treasury.setProjectShare(address(nft), address(pledge), 5_000);
        treasury.depositFee{value: 1 ether}(address(nft)); // half is the project's
        assertEq(treasury.budgetOf(address(nft)), 0.5 ether);
        (uint256 toFloor, uint256 toProject) = pledge.pending();
        assertEq(toFloor, 0.25 ether);
        assertEq(toProject, 0.25 ether);
        pledge.flush();
        assertEq(treasury.owedTo(address(pledge)), 0);
        assertEq(treasury.budgetOf(address(nft)), 0.75 ether);
        assertEq(team.balance, 0.25 ether);
    }

    /// Nobody can take the address a project expects its next pledge to have. A script that creates a pledge
    /// and points royalties at it works the address out in advance.
    function test_aPledgesAddressDependsOnlyOnItsCreator() public {
        uint256 state = vm.snapshotState();
        vm.prank(team);
        address expected = address(factory.create(address(nft), 7_000, 0));
        vm.revertToState(state);

        vm.startPrank(bob);
        address first = address(factory.create(address(nft), 7_000, 0));
        address second = address(factory.create(address(nft), 7_000, 0));
        vm.stopPrank();
        assertTrue(first != expected && second != expected && first != second);
        assertEq(factory.pledgeCountBy(bob), 2);
        vm.prank(team);
        assertEq(address(factory.create(address(nft), 7_000, 0)), expected);
    }

    function test_creation_validation() public {
        vm.startPrank(team);
        vm.expectRevert(FloorPledge.InvalidPledge.selector);
        factory.create(address(nft), 0, 0);
        vm.expectRevert(FloorPledge.InvalidPledge.selector);
        factory.create(address(nft), 10_001, 0);
        vm.expectRevert(FloorPledgeFactory.NotAContract.selector);
        factory.create(address(0xbeef), 5_000, 0);
        vm.expectRevert(FloorPledge.InvalidPledge.selector);
        pledge.setPledge(10_001);
        vm.stopPrank();
        vm.expectRevert(FloorPledge.ZeroAddress.selector);
        new FloorPledge(treasury, IWETH(address(weth)), address(nft), address(0), 5_000, 0);
    }

    function test_factoryListsPledgesNewestFirst() public {
        assertTrue(factory.isPledge(address(pledge)));
        assertFalse(factory.isPledge(address(this)));
        address[] memory made = new address[](5);
        made[0] = address(pledge);
        for (uint256 i = 1; i < 5; ++i) {
            made[i] = address(factory.create(address(nft), uint16(i), 0));
        }
        assertEq(factory.pledgeCountOf(address(nft)), 5);
        address[] memory page = factory.pledgesOf(address(nft), 0, 2);
        assertEq(page.length, 2);
        assertEq(page[0], made[4]);
        assertEq(page[1], made[3]);
        page = factory.pledgesOf(address(nft), 3, 10);
        assertEq(page.length, 2);
        assertEq(page[0], made[1]);
        assertEq(page[1], made[0]);
        assertEq(factory.pledgesOf(address(nft), 5, 10).length, 0);
        assertEq(factory.pledgesOf(address(nft), 50, 10).length, 0);
    }

    /// Anyone can add to a collection's list, so a page or a bot that only reads its beginning could be made
    /// to miss the project's own pledge. The list by creator is the project's alone.
    function test_strangersCannotHideAProjectsOwnPledge() public {
        for (uint256 i; i < 60; ++i) {
            vm.prank(address(uint160(0x1000 + i)));
            factory.create(address(nft), 1, 0);
        }
        address[] memory page = factory.pledgesOf(address(nft), 0, 50);
        for (uint256 i; i < page.length; ++i) {
            assertTrue(page[i] != address(pledge)); // pushed off the first page
        }
        address[] memory own = factory.pledgesBy(team, 0, 50);
        assertEq(own.length, 1);
        assertEq(own[0], address(pledge));

        vm.prank(team);
        address second = address(factory.create(address(treasury), 7_000, 0)); // for another collection
        own = factory.pledgesBy(team, 0, 1);
        assertEq(own.length, 1);
        assertEq(own[0], second);
        assertEq(factory.pledgesBy(team, 1, 5)[0], address(pledge));
        assertEq(factory.pledgesBy(team, 2, 5).length, 0);
        assertEq(factory.pledgeCountBy(team), 2);
        assertEq(factory.pledgeCountBy(address(nft)), 0);
    }

    /// Third review, finding 6c. Blur credits royalties on accepted bids to a pool that only the holder can
    /// take them out of. A pledge could not, so they were stuck in it for good.
    function test_unwrap_fetchesWhatAMarketplaceHoldsForThePledge() public {
        MarketPool pool = new MarketPool();
        pool.depositFor{value: 2 ether}(address(pledge));
        vm.prank(carol); // anyone
        pledge.unwrap(IWETH(address(pool)));
        assertEq(pool.balanceOf(address(pledge)), 0);
        (uint256 floorPart, uint256 projectPart) = pledge.pending();
        assertEq(floorPart, 1 ether); // income like any other
        assertEq(projectPart, 1 ether);
        pledge.flush();
        assertEq(treasury.budgetOf(address(nft)), 1 ether);
        assertEq(team.balance, 1 ether);

        // for wrapped ETH it does what `flush` does first
        _sendWrapped(1 ether);
        pledge.unwrap(IWETH(address(weth)));
        assertEq(address(pledge).balance, 1 ether);
        assertEq(weth.balanceOf(address(pledge)), 0);
        pledge.flush();
        assertEq(treasury.budgetOf(address(nft)), 1.5 ether);
    }

    /// Whatever contract is named as the wrapper, being called by the pledge gives it no power over it.
    function test_unwrap_givesAHostileContractNothing() public {
        _send(3 ether);
        HostileWrapper wrapper = new HostileWrapper(pledge);
        pledge.unwrap(IWETH(address(wrapper)));
        assertEq(wrapper.refused(), 6);
        assertEq(address(pledge).balance, 3 ether);
        assertEq(pledge.project(), team);
        assertEq(pledge.pledgeBps(), 5_000);
        assertEq(pledge.lockedUntil(), 0);
        vm.expectRevert(); // an account without code is refused too
        pledge.unwrap(IWETH(makeAddr("nothing here")));
    }

    /// FloorGuard's own marketplace pays ERC-2981 royalties with a gas limit; a pledge fits in it.
    function test_marketplaceRoyaltyReachesThePledge() public {
        nft.setRoyalty(address(pledge), 500);
        vm.prank(bob);
        uint256 offerId =
            marketplace.makeCollectionOffer{value: 10 ether}(address(nft), 1, block.timestamp + 1 days);
        _mintApproved(alice, 1, address(marketplace));
        vm.prank(alice);
        marketplace.acceptOffer(offerId, 1, 0);
        assertEq(address(pledge).balance, 0.5 ether);
    }

    /// Whatever arrives and whenever it is flushed, every wei goes to the floor or the project, and the
    /// floor's part is the pledge in force.
    function testFuzz_flush_conserves(uint96[6] memory ethIn, uint96[6] memory wethIn, uint16[6] memory bps)
        public
    {
        vm.deal(address(this), type(uint128).max);
        uint256 inTotal;
        uint256 expectFloor;
        for (uint256 i; i < 6; ++i) {
            _send(ethIn[i]);
            _sendWrapped(wethIn[i]);
            uint256 amount = uint256(ethIn[i]) + wethIn[i];
            inTotal += amount;
            expectFloor += amount * pledge.pledgeBps() / 10_000; // the pledge it arrived under
            vm.prank(team);
            pledge.setPledge(uint16(bound(bps[i], 0, 10_000))); // flushes first
            skip(uint256(bps[i]) % 40 days);
        }
        assertEq(treasury.budgetOf(address(nft)), expectFloor);
        assertEq(team.balance, inTotal - expectFloor);
        assertEq(address(pledge).balance, 0);
        assertEq(pledge.totalToFloor() + pledge.totalToProject(), inTotal);
    }
}
