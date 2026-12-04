const fs=require('fs'),path=require('path'),sharp=require('/app/api/node_modules/sharp');
(async()=>{const root='/cache',s=JSON.parse(fs.readFileSync(root+'/snapshot-4007.json'));const jp=s.images.filter(i=>i.locale==='ja');
 async function ph(image){const a=await sharp(fs.readFileSync(path.join(root,image.object))).resize(9,8).greyscale().raw().toBuffer();return Array.from({length:64},(_,i)=>a[Math.floor(i/8)*9+i%8]>a[Math.floor(i/8)*9+i%8+1]?1:0);}
 const hashes=new Map();for(const image of s.images)hashes.set(image.object,await ph(image));
 const dist=(x,y)=>x.reduce((n,v,i)=>n+(v!==y[i]),0);const candidates=s.images.filter(i=>i.locale!=='ja').map(i=>{const matches=jp.map(j=>({ciid:j.ciid,distance:dist(hashes.get(i.object),hashes.get(j.object))})).sort((a,b)=>a.distance-b.distance);return {...i,anchor:matches[0],second:matches[1]};});
 fs.writeFileSync('/out/artwork-candidates.json',JSON.stringify(candidates,null,2));
 const img=i=>`<figure><img src="data:image/webp;base64,${fs.readFileSync(path.join(root,i.object)).toString('base64')}"><figcaption>${i.locale}:${i.ciid}${i.anchor?' d='+i.anchor.distance:''}</figcaption></figure>`;
 let html='<style>body{font-family:sans-serif;color:#111;background:#fff}section{display:flex;flex-wrap:wrap;border-bottom:1px solid #555;margin-bottom:12px}figure{margin:3px}img{width:115px;height:115px;object-fit:contain}figcaption{font-size:12px}</style>';
 for(const anchor of jp){html+='<section>'+img(anchor)+candidates.filter(c=>c.anchor.ciid===anchor.ciid).map(img).join('')+'</section>';}
 fs.writeFileSync('/out/artwork-review.html',html);console.log(candidates.map(c=>[c.locale,c.ciid,c.anchor.ciid,c.anchor.distance,c.second.distance]));})();
