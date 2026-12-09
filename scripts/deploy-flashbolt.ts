import { ethers } from "hardhat";

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Deploying FlashBoltArbitrage with", deployer.address);

  const admin = process.env.FLASHBOLT_ADMIN || deployer.address;
  const Factory = await ethers.getContractFactory("FlashBoltArbitrage");
  const contract = await Factory.deploy(admin);
  await contract.waitForDeployment();

  const addr = await contract.getAddress();
  console.log("FlashBoltArbitrage deployed to:", addr);
  console.log("Admin:", admin);
  console.log("ChainId:", (await ethers.provider.getNetwork()).chainId);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
