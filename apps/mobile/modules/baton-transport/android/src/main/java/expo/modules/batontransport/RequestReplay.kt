package expo.modules.batontransport

import okhttp3.OkHttpClient
import okhttp3.RequestBody
import okio.BufferedSink

// A socket can close after the server commits a message but before its response arrives.
// Only reads may recover transparently. Explicit retries create a new call and body.
internal fun OkHttpClient.Builder.configureReplay(method: String) {
  retryOnConnectionFailure(method.equals("GET", true) || method.equals("HEAD", true))
}

// Also prevent HTTP follow-ups (e.g. a 503 with Retry-After: 0) from replaying a payload.
internal fun RequestBody.singleUse(): RequestBody {
  val source = this
  return object : RequestBody() {
    override fun contentType() = source.contentType()
    override fun contentLength() = source.contentLength()
    override fun isOneShot() = true
    override fun writeTo(sink: BufferedSink) = source.writeTo(sink)
  }
}
