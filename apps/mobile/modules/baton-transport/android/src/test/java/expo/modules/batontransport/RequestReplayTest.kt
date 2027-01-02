package expo.modules.batontransport

import com.sun.net.httpserver.HttpServer
import java.io.IOException
import java.net.InetSocketAddress
import java.util.concurrent.atomic.AtomicInteger
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.*
import org.junit.Test

class RequestReplayTest {
  @Test fun onlyReadsRecoverConnections() {
    for (method in listOf("GET", "head", "POST", "PUT", "PATCH", "DELETE")) {
      val client = OkHttpClient.Builder().apply { configureReplay(method) }.build()
      assertEquals(method, method in listOf("GET", "head"), client.retryOnConnectionFailure)
    }
  }

  @Test fun lostReceiptDoesNotReplayACommittedWrite() = exercise(false)
  @Test fun immediateRetryAfterDoesNotReplayAWrite() = exercise(true)

  private fun exercise(unavailable: Boolean) {
    val writes = AtomicInteger()
    val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    server.createContext("/") { exchange ->
      exchange.use {
        if (it.requestMethod == "GET") it.sendResponseHeaders(200, -1)
        else {
          it.requestBody.readBytes()
          writes.incrementAndGet()
          if (unavailable) {
            it.responseHeaders.add("Retry-After", "0")
            it.sendResponseHeaders(503, -1)
          }
        }
      }
    }
    server.start()
    val base = OkHttpClient()
    try {
      val request = Request.Builder().url("http://127.0.0.1:${server.address.port}/")
      base.newCall(request.build()).execute().use { assertEquals(200, it.code) }
      val client = base.newBuilder().apply { configureReplay("POST") }.build()
      val body = "test".toRequestBody().singleUse()
      assertTrue(body.isOneShot())
      try {
        client.newCall(request.post(body).build()).execute().use {
          assertTrue(unavailable)
          assertEquals(503, it.code)
        }
      } catch (error: IOException) {
        if (unavailable) throw error
      }
      assertEquals(1, writes.get())
    } finally {
      base.connectionPool.evictAll()
      server.stop(0)
    }
  }
}
