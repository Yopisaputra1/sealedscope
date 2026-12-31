const hre=require("hardhat");
async function main(){
 const [program,triager,researcher,auditor]=await hre.ethers.getSigners();
 const V=await hre.ethers.getContractFactory("SealedScopeVault");
 const caps=[0,100000000n,500000000n,1000000000n,2500000000n];
 try{
  const v=await V.deploy("0xbD875FBC6048461f703691793049Da082CeF9e78",program.address,triager.address,auditor.address,caps);
  await v.waitForDeployment();
  console.log("local deploy",await v.getAddress());
  console.log("caps", (await Promise.all([0,1,2,3,4].map(i=>v.severityCaps(i)))).map(String).join(","));
  console.log("token",await v.token(),"program",await v.program(),"triager",await v.triager());
  console.log("nextReportId",(await v.nextReportId()).toString());
 }catch(e){console.log("local deploy ERR",e.shortMessage||e.message)}
}
main();
