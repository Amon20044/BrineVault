// Inject the host's AWS SDK v3. Credentials stay with its default provider chain.
import {replica,s3Store,ReplicaError} from './replica.mjs'
export function awsStorage({sdk,bucket,region}) {
  if(!sdk || ['S3Client','GetObjectCommand','PutObjectCommand','ListObjectsV2Command']
    .some(key=>typeof sdk[key]!=='function')||typeof bucket!=='string'||
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)||bucket.includes('..')||
    typeof region!=='string'||!/^[a-z]{2}(?:-[a-z0-9]+)+-[0-9]+$/.test(region))
    throw new ReplicaError('invalid_provider')
  const client=new sdk.S3Client({region,maxAttempts:1})
  const store=s3Store({client,bucket,commands:sdk,profile:'aws'})
  return {
    snapshot({scope,snapshot,attempts,timeoutMs,pageSize}) {
      return replica({store,scope,snapshot,attempts,timeoutMs,pageSize})
    },
    close(){client.destroy()}
  }
}
