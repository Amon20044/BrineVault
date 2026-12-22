import { frames } from './protocol.mjs'

let iterator
self.onmessage = async ({data}) => {
  try {
    if (data.session) iterator = frames(data.session, data.options)
    const item = await iterator.next()
    if (item.done) {
      self.postMessage({ done: true })
      self.close()
    } else {
      self.postMessage(item, [item.value.bytes.buffer])
    }
  } catch (error) {
    self.postMessage({error: error.code || 'read_failed', status: error.status || 0})
    self.close()
  }
}
