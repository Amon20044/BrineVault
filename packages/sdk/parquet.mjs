// A Parquet reader can use the same pinned readAt to locate its column chunks.
export async function parquetFooter(file,{signal,maxMetadataBytes=16*1024*1024}={}) {
  const {size}=file
  if(!Number.isSafeInteger(size) || size<12 || !Number.isSafeInteger(maxMetadataBytes) ||
    maxMetadataBytes<1 || maxMetadataBytes>16*1024*1024) throw new Error('invalid_parquet_size')
  const [first,last]=await Promise.all([file.readAt(0,4,{signal}),file.readAt(size-8,8,{signal})])
  const magic=bytes=>String.fromCharCode(...bytes)
  if(magic(first)==='PARE'||magic(last.subarray(4))==='PARE') throw new Error('encrypted_parquet_unsupported')
  if(magic(first)!=='PAR1' || magic(last.subarray(4))!=='PAR1') throw new Error('invalid_parquet')
  const length=new DataView(last.buffer,last.byteOffset,4).getUint32(0,true)
  const offset=size-8-length
  if(!length || offset<4 || length>maxMetadataBytes) throw new Error('invalid_parquet_footer')
  return {offset,length,metadata:await file.readAt(offset,length,{signal})}
}
