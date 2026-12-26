package dev.keeper.mobile

import org.junit.Assert.*
import org.junit.Test
import kotlin.random.Random

class BarScrollTest {
    @Test fun aWobbleNeverFlipsTheBarButADeliberateDragDoes() {
        repeat(200) { seed ->
            val random = Random(seed)
            val bar = BarScroll(100f)
            for (direction in listOf(-1, 1, -1)) {
                // Scroll one way with reversals that stay shorter than the threshold.
                repeat(60) {
                    bar.drag(direction * (20 + random.nextFloat() * 60))
                    val before = bar.hidden
                    bar.drag(-direction * random.nextFloat() * 19)
                    assertEquals("seed $seed", before, bar.hidden)
                }
                assertEquals("seed $seed", direction < 0, bar.hidden)
            }
        }
    }

    @Test fun thresholdDoesNotDependOnHowTheDragIsSplitIntoEvents() {
        for (steps in listOf(1, 4, 100)) {
            val bar = BarScroll(100f)
            repeat(steps) { bar.drag(-128f / steps) }
            assertTrue("$steps steps", bar.hidden)
            repeat(steps) { bar.drag(64f / steps) }
            assertTrue("$steps steps", bar.hidden)
            repeat(steps) { bar.drag(64f / steps) }
            assertFalse("$steps steps", bar.hidden)
        }
    }

    @Test fun showingAfterAFilterChangeStartsAfresh() {
        val bar = BarScroll(100f)
        bar.drag(-500f)
        bar.show()
        assertFalse(bar.hidden)
        bar.drag(-99f)
        assertFalse(bar.hidden)
        bar.drag(-1f)
        assertTrue(bar.hidden)
    }
}
