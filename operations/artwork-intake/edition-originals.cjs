'use strict';
// 기존 공급처에서 원본이 없었던 CID에 대해서만 추가 공급처의 공개 목록을 조회한다.
const fs=require('node:fs/promises');
const {client,sha256}=require('./sources.cjs');
const sharp=require('sharp');
const request=client();
async function main(){
  const dir='/work/alternates';
  await fs.mkdir(dir);
  for(const cid of require('/ids.json')){
    if(!/^[1-9]\d+$/.test(cid))throw Error('CID');
    const images=[];
    const query='https://db.ygoprodeck.com/api/v7/cardinfo.php?misc=yes&konami_id='+cid;
    try{
      const data=JSON.parse(await request(query)).data;
      for(const row of data.filter(x=>String(x.misc_info?.[0].konami_id)===cid)){
        for(const item of row.card_images){
          const url=item.image_url_cropped;
          if(!/^https:\/\/images\.ygoprodeck\.com\/images\/cards_cropped\/\d+\.jpg$/.test(url))continue;
          const b=await request(url),{width,height}=await sharp(b).metadata();
          const digest=sha256(b);
          if(width<512||height<512)continue;
          const object='alternates/'+cid+'-'+digest+'.jpg';
          await fs.writeFile('/work/'+object,b,{flag:'wx'});
          images.push({id:String(item.id),provider:'ygoprodeck',url,width,height,sha256:digest,object});
        }
      }
    }catch(e){
      if(!/^HTTP_4(00|04)$/.test(e.message))throw e;
    }
    await fs.writeFile(dir+'/'+cid+'.json',JSON.stringify({query,images}),{flag:'wx'});
    if(images.length)console.log(cid,images.length);
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
