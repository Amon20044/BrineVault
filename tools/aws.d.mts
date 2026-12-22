import type {Replica} from './replica.mjs'
export function awsStorage(config:{
  sdk:{S3Client:Function;PutObjectCommand:Function;GetObjectCommand:Function;ListObjectsV2Command:Function}
  bucket:string;region:string
}):{
  snapshot(options:{scope:string;snapshot:string;attempts?:number;timeoutMs?:number;pageSize?:number}):Replica
  close():void
}
