// Repair ownership only, without reading or changing private JSON contents.
import {lstat,stat,realpath,readdir,mkdir,chown,chmod} from 'node:fs/promises';
import {join} from 'node:path';
const base='/var/lib/amo',folder=base+'/amocrm-snapshots',owner=await stat(base);
if(owner.uid===0)throw Error('Служебная папка должна принадлежать пользователю amo');
await mkdir(folder,{recursive:true,mode:0o700});
if(await realpath(folder)!==folder)throw Error('Неожиданный путь архива');
const entries=[];
async function inspect(path){
 if(path!==folder&&!path.startsWith(folder+'/'))throw Error('Путь вне архива');
 const info=await lstat(path);
 if(info.isSymbolicLink()||!info.isDirectory()&&!info.isFile())throw Error('Неподдерживаемый объект архива');
 entries.push({path,directory:info.isDirectory()});
 if(info.isDirectory())for(const name of await readdir(path))await inspect(join(path,name));
}
await inspect(folder);
for(const entry of entries){await chown(entry.path,owner.uid,owner.gid);await chmod(entry.path,entry.directory?0o700:0o600);}
console.log(JSON.stringify({snapshotAccessRepaired:true,files:entries.filter(value=>!value.directory).length,directories:entries.filter(value=>value.directory).length,contentsChanged:false}));
