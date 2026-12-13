// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Script, console2} from "forge-std/Script.sol";
import {PolicySponsor} from "../src/PolicySponsor.sol";
import {ReferenceApp} from "../src/ReferenceApp.sol";

/// Deploys ReferenceApp (unless APP is set) + PolicySponsor, allowlists app.ping, enrolls A and B.
///
///   forge script script/Deploy.s.sol --rpc-url $RPC_URL --broadcast
///
/// Env: PRIVATE_KEY (deployer = owner), ACCOUNT_A, ACCOUNT_B, VOUCHER_SIGNER,
///      optional: APP, QUOTA (default 3), MAX_GAS (default 200000), MAX_FEE_WEI (default 100 gwei),
///                COOLDOWN (default 0), GLOBAL_BUDGET (default 50)
contract Deploy is Script {
    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(pk);
        address a = vm.envAddress("ACCOUNT_A");
        address b = vm.envAddress("ACCOUNT_B");
        address signer = vm.envAddress("VOUCHER_SIGNER");

        uint64 quota = uint64(vm.envOr("QUOTA", uint256(3)));
        uint64 maxGas = uint64(vm.envOr("MAX_GAS", uint256(200_000)));
        uint256 maxFee = vm.envOr("MAX_FEE_WEI", uint256(100 gwei));
        uint64 cooldown = uint64(vm.envOr("COOLDOWN", uint256(0)));
        uint256 budget = vm.envOr("GLOBAL_BUDGET", uint256(50));

        vm.startBroadcast(pk);

        address app = vm.envOr("APP", address(0));
        if (app == address(0)) app = address(new ReferenceApp());

        PolicySponsor sp = new PolicySponsor(deployer, signer, maxGas, maxFee, cooldown, budget);
        sp.setAllowed(app, ReferenceApp.ping.selector, true);

        address[] memory who = new address[](2);
        who[0] = a;
        who[1] = b;
        sp.enroll(who, quota);

        vm.stopBroadcast();

        console2.log("ReferenceApp  :", app);
        console2.log("PolicySponsor :", address(sp));
        console2.log("Next: fund the vault for this payer via SponsorRegistry lockFor(<PolicySponsor>) - see README step 4");
    }
}
