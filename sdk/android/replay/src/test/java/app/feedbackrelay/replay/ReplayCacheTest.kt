package app.feedbackrelay.replay

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class ReplayCacheTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun filesStayInTheDedicatedFolderAndIncludeTheirExpiry() {
        val file = ReplayCache.create(folder.root, 60_000)
        assertEquals(File(folder.root, "relay-replay"), file.parentFile)
        assertTrue(file.isFile)
        assertTrue(file.name.startsWith("60000-"))
        assertTrue(file.name.endsWith(".mp4"))
    }

    @Test fun pruningDeletesOnlyExpiredOwnedFiles() {
        val expired = ReplayCache.create(folder.root, 10)
        val unexpired = ReplayCache.create(folder.root, 30)
        val unrelated = File(expired.parentFile, "host-video.mp4").apply { writeText("host") }
        val outside = File(folder.root, expired.name).apply { writeText("host") }
        val malformed = File(expired.parentFile, "1-not-a-relay-id.mp4").apply { writeText("host") }
        ReplayCache.prune(folder.root, 20)
        assertFalse(expired.exists())
        assertTrue(unexpired.exists())
        listOf(unrelated, outside, malformed).forEach { assertEquals("host", it.readText()) }
    }

    @Test fun pruningAMissingFolderDoesNotCreateIt() {
        ReplayCache.prune(folder.root, Long.MAX_VALUE)
        assertFalse(File(folder.root, "relay-replay").exists())
    }
}
