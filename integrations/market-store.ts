import {openSync,readFileSync,constants as c,writeFileSync,mkdirSync,fstatSync,renameSync,lstatSync,closeSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {check,type Venue} from '../packages/core/src/market/catalog/policy.js';
import type {Store} from '../packages/core/src/market/catalog/catalog.js';

// The public quote process is passed its own cache directory, never an account directory.
// A cached sheet may populate search and status only. It never authorizes a request.
export function onDisk(root:string):Store{
 mkdirSync(root,{recursive:true,mode:0o700});
 const path=(v:Venue)=>{check(lstatSync(root).isDirectory(),'缓存路径无效');return join(root,v+'.json')};
 return {
   read(v){
     try{
       const fd=openSync(path(v),c.O_RDONLY|c.O_NOFOLLOW|c.O_NONBLOCK);
       try{
         const st=fstatSync(fd);if(!st.isFile()||st.size>8*1024*1024)return;
         const data=JSON.parse(readFileSync(fd,'utf8'));
         if(data.venue===v&&Number.isSafeInteger(data.asOf)&&Array.isArray(data.rows)&&data.rows.length&&
           data.rows.every((x:any)=>x.venue===v&&typeof x.symbol==='string'&&typeof x.base==='string'&&typeof x.quote==='string'))return data
       }finally{closeSync(fd)}
     }catch{return}
   },
   write(v,data){
     const dest=path(v),temp=dest+'.'+randomUUID();
     writeFileSync(temp,JSON.stringify(data),{flag:'wx',mode:0o600});renameSync(temp,dest)
   }
 }
}
