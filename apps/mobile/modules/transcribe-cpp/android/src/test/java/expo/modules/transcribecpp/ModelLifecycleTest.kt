package expo.modules.transcribecpp

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

// v0.37 review S1/S2: the TranscribeCpp model lifecycle under real threads. "Native" calls
// block an IO thread on a latch, like a JNI call, which coroutine cancellation cannot
// interrupt. The fake free() fails the test on a double free, an unknown handle, or a free
// of the handle a run is using.
//
// Run: ./gradlew :transcribe-cpp:testReleaseUnitTest (from apps/mobile/android).
class ModelLifecycleTest {
  private class FakeNative {
    val live: MutableSet<Long> = ConcurrentHashMap.newKeySet()
    val freed = CopyOnWriteArrayList<Long>()
    val aborts = CopyOnWriteArrayList<Long>()
    @Volatile var running = 0L

    fun free(h: Long) {
      if (h !in live) fail("free of a handle that is not live: $h (double free?)")
      if (h == running) fail("freed handle $h while a run was using it")
      live.remove(h)
      freed.add(h)
    }

    fun loaded(h: Long): Long {
      live.add(h)
      return h
    }
  }

  private fun CountDownLatch.awaitOrFail() {
    if (!await(10, TimeUnit.SECONDS)) fail("latch timed out")
  }

  private suspend fun ModelLifecycle.loadNow(fake: FakeNative, h: Long) =
    load("/m$h.gguf") { store -> withContext(Dispatchers.IO) { store(fake.loaded(h)) } }

  @Test
  fun `v0_37 a load cancelled mid native call still owns its model, so it is freed later`() = runBlocking {
    val fake = FakeNative()
    val lc = ModelLifecycle(fake::free, { fake.aborts += it }, lockWaitMs = 200)
    val inNative = CountDownLatch(1)
    val finish = CountDownLatch(1)
    val job = launch(Dispatchers.Default) {
      lc.load("/m.gguf") { store ->
        withContext(Dispatchers.IO) {
          inNative.countDown()
          finish.awaitOrFail()
          store(fake.loaded(7L))
        }
      }
    }
    inNative.awaitOrFail()
    job.cancel() // a JS reload tears down Expo's scope mid-load
    finish.countDown()
    job.join()
    assertEquals(7L, lc.handle)
    // The next load frees it first: never two models resident.
    lc.loadNow(fake, 8L)
    assertEquals(listOf(7L), fake.freed)
    assertTrue(lc.release())
    assertEquals(listOf(7L, 8L), fake.freed)
    assertTrue(fake.live.isEmpty())
  }

  @Test
  fun `v0_37 a release that gives up while a run is stuck is honoured when the run returns`() = runBlocking {
    val fake = FakeNative()
    val lc = ModelLifecycle(fake::free, { fake.aborts += it }, lockWaitMs = 100)
    lc.loadNow(fake, 5L)
    val inRun = CountDownLatch(1)
    val unstick = CountDownLatch(1)
    val run = async(Dispatchers.Default) {
      lc.run("t1", { "aborted" }) { h, _ ->
        withContext(Dispatchers.IO) {
          fake.running = h
          inRun.countDown()
          unstick.awaitOrFail()
          fake.running = 0
          "done"
        }
      }
    }
    inRun.awaitOrFail()
    assertFalse(lc.release()) // stuck: told to abort, gives up after 100 ms
    assertEquals(1, fake.aborts.size)
    assertEquals(5L, lc.handle)
    unstick.countDown()
    assertEquals("done", run.await())
    assertEquals(listOf(5L), fake.freed) // the run freed it on its way out
    assertEquals(0L, lc.handle)
  }

  @Test
  fun `v0_37 a run that ends between the release's timed wait and its record is still freed`() = runBlocking {
    val fake = FakeNative()
    val unstick = CountDownLatch(1)
    val runExited = CountDownLatch(1)
    val lc =
      ModelLifecycle(fake::free, { fake.aborts += it }, lockWaitMs = 100, onReleaseGaveUp = {
        unstick.countDown()
        runExited.awaitOrFail()
      })
    lc.loadNow(fake, 5L)
    val inRun = CountDownLatch(1)
    val run = launch(Dispatchers.Default) {
      try {
        lc.run("t1", { Unit }) { h, _ ->
          withContext(Dispatchers.IO) {
            fake.running = h
            inRun.countDown()
            unstick.awaitOrFail()
            fake.running = 0
          }
        }
      } finally {
        runExited.countDown()
      }
    }
    inRun.awaitOrFail()
    assertTrue(lc.release())
    run.join()
    assertEquals(listOf(5L), fake.freed)
    assertEquals(0L, lc.handle)
  }

  @Test
  fun `v0_37 a release during a slow load frees the model that load brings in`() = runBlocking {
    val fake = FakeNative()
    val lc = ModelLifecycle(fake::free, { fake.aborts += it }, lockWaitMs = 100)
    val inNative = CountDownLatch(1)
    val finish = CountDownLatch(1)
    val load = launch(Dispatchers.Default) {
      lc.load("/m9.gguf") { store ->
        withContext(Dispatchers.IO) {
          inNative.countDown()
          finish.awaitOrFail()
          store(fake.loaded(9L))
        }
      }
    }
    inNative.awaitOrFail()
    assertFalse(lc.release())
    finish.countDown()
    load.join()
    assertEquals(listOf(9L), fake.freed)
    assertEquals(0L, lc.handle)
  }

  @Test
  fun `v0_37 a load asked for after a release is not freed by that release`() = runBlocking {
    val fake = FakeNative()
    val lc = ModelLifecycle(fake::free, { fake.aborts += it }, lockWaitMs = 100)
    lc.loadNow(fake, 5L)
    val inRun = CountDownLatch(1)
    val unstick = CountDownLatch(1)
    val run = launch(Dispatchers.Default) {
      lc.run("t1", { Unit }) { h, _ ->
        withContext(Dispatchers.IO) {
          fake.running = h
          inRun.countDown()
          unstick.awaitOrFail()
          fake.running = 0
        }
      }
    }
    inRun.awaitOrFail()
    assertFalse(lc.release())
    unstick.countDown()
    run.join()
    lc.loadNow(fake, 6L)
    lc.run("t2", { Unit }) { _, _ -> }
    assertEquals(6L, lc.handle)
    assertEquals(listOf(5L), fake.freed)
  }

  @Test
  fun `v0_37 a second call while a run holds the model is refused, and an early abort skips the run`() = runBlocking {
    val fake = FakeNative()
    val lc = ModelLifecycle(fake::free, { fake.aborts += it }, lockWaitMs = 100)
    lc.loadNow(fake, 5L)
    val inRun = CountDownLatch(1)
    val unstick = CountDownLatch(1)
    val run = launch(Dispatchers.Default) {
      lc.run("t1", { Unit }) { _, _ ->
        withContext(Dispatchers.IO) {
          inRun.countDown()
          unstick.awaitOrFail()
        }
      }
    }
    inRun.awaitOrFail()
    try {
      lc.run("t2", { Unit }) { _, _ -> }
      fail("expected Busy")
    } catch (_: ModelLifecycle.Busy) {
    }
    unstick.countDown()
    run.join()
    lc.abort("t3")
    var ran = false
    val result = lc.run("t3", { "skipped" }) { _, _ -> ran = true; "ran" }
    assertEquals("skipped", result)
    assertFalse(ran)
  }

  private fun spin(ns: Long) {
    val end = System.nanoTime() + ns
    while (System.nanoTime() < end) {
    }
  }

  // Review round 2, R2-1: a release whose timed wait ends just as a load lets go of the lock
  // could take the lock and still report a timeout, leaving it held for good (every later load
  // Busy, ModelGate shut). With a 1 ms wait against a 0.5-1.5 ms holder the boundary is common;
  // the old timedLock leaked the lock 93 times in 40,000 of these.
  @Test
  fun `v0_37 a release timing out at the moment a load lets go never keeps the lock`() = runBlocking {
    var leaked = 0
    repeat(5_000) { i ->
      val lc = ModelLifecycle({}, {}, lockWaitMs = 1)
      val inNative = CountDownLatch(1)
      val holder = async(Dispatchers.Default) {
        try {
          lc.load("/m") { store ->
            withContext(Dispatchers.IO) {
              inNative.countDown()
              spin(500_000L + (i % 100) * 10_000L)
              store(0)
            }
          }
        } catch (_: ModelLifecycle.Busy) {
          inNative.countDown()
        }
      }
      inNative.awaitOrFail()
      val release = async(Dispatchers.Default) { lc.release() }
      holder.await()
      release.await()
      var gotLock = false
      repeat(50) {
        if (!gotLock) {
          try {
            lc.load("/x") { store -> store(0) }
            gotLock = true
          } catch (_: ModelLifecycle.Busy) {
          }
        }
      }
      if (!gotLock) leaked++
    }
    assertEquals("locks left held after a timed-out release", 0, leaked)
  }
}
