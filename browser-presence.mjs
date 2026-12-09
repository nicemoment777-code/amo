import {randomBytes} from 'node:crypto';
export function createBrowserPresence({now=Date.now,ttl=90000,sessionActive=()=>true}={}){
  let owner=null;
  const valid=()=>owner&&owner.until>now()&&sessionActive(owner.session);
  const view=client=>({active:!!(valid()&&owner.client===client),device:valid()?owner.device:null,expiresAt:valid()?owner.until:0});
  return {
    acquire(session,client,device){
      if(!session||!device||!/^[a-f0-9]{32}$/.test(client||''))throw Error('Не удалось подключить браузер к этому компьютеру');
      owner={session,client,device,lease:randomBytes(24).toString('hex'),until:now()+ttl};
      return {...view(client),lease:owner.lease};
    },
    renew(session,client,lease){
      if(!owner||owner.session!==session||owner.client!==client||owner.lease!==lease||!sessionActive(session))return {active:false,recoverable:!owner};
      owner.until=now()+ttl;return {...view(client),lease:owner.lease};
    },
    resume(session,client,device){
      if(owner)return {active:false,recoverable:false};
      return this.acquire(session,client,device);
    },
    release(session,client,lease){if(owner&&owner.session===session&&owner.client===client&&owner.lease===lease)owner=null;return {active:false};},
    releaseSession(session){if(owner?.session===session)owner=null;},
    allows(device){return !!(valid()&&owner.device===device);},
    allowsPage(session,client,lease,device){return !!(valid()&&owner.session===session&&owner.client===client&&owner.lease===lease&&owner.device===device);},
    status(device){return {active:this.allows(device),lease:this.allows(device)?owner.lease:null,expiresAt:this.allows(device)?owner.until:0};},
    view
  };
}
