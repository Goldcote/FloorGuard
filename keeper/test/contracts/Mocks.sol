// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

interface INft {
    function transferFrom(address from, address to, uint256 tokenId) external;
}

interface IToken {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IBorrower {
    function onMorphoFlashLoan(uint256 assets, bytes calldata data) external;
}

/// @dev Stands at the address of Seaport 1.6 in the keeper's tests, for the one kind of order the keeper buys:
///      a single ERC-721 for ETH. The order has to be exactly what its seller signed, hashed the way Seaport
///      does it, so a field that got lost or mixed up on the way here is noticed. Seaport's errors have the
///      same names. The code is put in place without its constructor: constants only, no immutables.
contract MockSeaport {
    struct OfferItem {
        uint8 itemType;
        address token;
        uint256 identifierOrCriteria;
        uint256 startAmount;
        uint256 endAmount;
    }

    struct ConsiderationItem {
        uint8 itemType;
        address token;
        uint256 identifierOrCriteria;
        uint256 startAmount;
        uint256 endAmount;
        address payable recipient;
    }

    struct OrderParameters {
        address offerer;
        address zone;
        OfferItem[] offer;
        ConsiderationItem[] consideration;
        uint8 orderType;
        uint256 startTime;
        uint256 endTime;
        bytes32 zoneHash;
        uint256 salt;
        bytes32 conduitKey;
        uint256 totalOriginalConsiderationItems;
    }

    struct AdvancedOrder {
        OrderParameters parameters;
        uint120 numerator;
        uint120 denominator;
        bytes signature;
        bytes extraData;
    }

    struct CriteriaResolver {
        uint256 orderIndex;
        uint8 side;
        uint256 index;
        uint256 identifier;
        bytes32[] criteriaProof;
    }

    string private constant OFFER_ITEM =
        "OfferItem(uint8 itemType,address token,uint256 identifierOrCriteria,uint256 startAmount,uint256 endAmount)";
    string private constant CONSIDERATION_ITEM =
        "ConsiderationItem(uint8 itemType,address token,uint256 identifierOrCriteria,uint256 startAmount,uint256 endAmount,address recipient)";
    string private constant ORDER =
        "OrderComponents(address offerer,address zone,OfferItem[] offer,ConsiderationItem[] consideration,uint8 orderType,uint256 startTime,uint256 endTime,bytes32 zoneHash,uint256 salt,bytes32 conduitKey,uint256 counter)";

    mapping(bytes32 orderHash => bool) public isFilled;

    error InvalidTime(uint256 startTime, uint256 endTime);
    error OrderAlreadyFilled(bytes32 orderHash);
    error InvalidSigner();
    error InsufficientNativeTokensSupplied();
    error NotAnOrderOfThisTest();

    function fulfillAdvancedOrder(
        AdvancedOrder calldata order,
        CriteriaResolver[] calldata resolvers,
        bytes32,
        address recipient
    ) external payable returns (bool) {
        OrderParameters calldata p = order.parameters;
        if (p.offer.length != 1 || p.offer[0].itemType != 2 || resolvers.length != 0) {
            revert NotAnOrderOfThisTest();
        }
        if (block.timestamp < p.startTime || block.timestamp >= p.endTime) {
            revert InvalidTime(p.startTime, p.endTime);
        }
        bytes32 orderHash = hashOf(p);
        if (isFilled[orderHash]) revert OrderAlreadyFilled(orderHash);
        isFilled[orderHash] = true;
        if (_signerOf(orderHash, order.signature) != p.offerer) revert InvalidSigner();

        INft(p.offer[0].token).transferFrom(p.offerer, recipient, p.offer[0].identifierOrCriteria);
        uint256 left = msg.value;
        for (uint256 i; i < p.consideration.length; ++i) {
            ConsiderationItem calldata item = p.consideration[i];
            if (item.itemType != 0) revert NotAnOrderOfThisTest();
            if (item.startAmount > left) revert InsufficientNativeTokensSupplied();
            left -= item.startAmount;
            _pay(item.recipient, item.startAmount);
        }
        if (left != 0) _pay(payable(msg.sender), left);
        return true;
    }

    /// @dev For a seller who has never cancelled their orders (counter 0).
    function hashOf(OrderParameters calldata p) public pure returns (bytes32) {
        bytes32[] memory offer = new bytes32[](p.offer.length);
        for (uint256 i; i < offer.length; ++i) {
            offer[i] = keccak256(abi.encode(keccak256(bytes(OFFER_ITEM)), p.offer[i]));
        }
        bytes32[] memory consideration = new bytes32[](p.consideration.length);
        for (uint256 i; i < consideration.length; ++i) {
            consideration[i] = keccak256(abi.encode(keccak256(bytes(CONSIDERATION_ITEM)), p.consideration[i]));
        }
        bytes memory start = abi.encode(
            keccak256(abi.encodePacked(ORDER, CONSIDERATION_ITEM, OFFER_ITEM)),
            p.offerer,
            p.zone,
            keccak256(abi.encodePacked(offer)),
            keccak256(abi.encodePacked(consideration)),
            p.orderType
        );
        bytes memory end = abi.encode(p.startTime, p.endTime, p.zoneHash, p.salt, p.conduitKey, uint256(0));
        return keccak256(bytes.concat(start, end));
    }

    function _signerOf(bytes32 orderHash, bytes calldata signature) private view returns (address) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("Seaport"),
                keccak256("1.6"),
                block.chainid,
                address(this)
            )
        );
        if (signature.length != 65) revert InvalidSigner();
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domain, orderHash));
        return ecrecover(digest, uint8(signature[64]), bytes32(signature[:32]), bytes32(signature[32:64]));
    }

    function _pay(address payable to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        require(ok);
    }
}

/// @dev Stands at the address of Morpho Blue: lends what it holds for one transaction, without a fee, and
///      takes it back by approval.
contract MockLender {
    function flashLoan(address token, uint256 assets, bytes calldata data) external {
        require(IToken(token).transfer(msg.sender, assets));
        IBorrower(msg.sender).onMorphoFlashLoan(assets, data);
        require(IToken(token).transferFrom(msg.sender, address(this), assets));
    }
}
