package dev.keeper.mobile

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

// Tracks net finger travel, clamped at both ends. The search bar changes only after
// a deliberate drag of the full distance, so a wobble or a lifting finger can't flip it.
internal class BarScroll(private val distance: Float) {
    private var travel = 0f
    var hidden by mutableStateOf(false)
        private set

    fun drag(delta: Float) {
        travel = (travel + delta).coerceIn(-distance, 0f)
        if (travel == -distance) hidden = true
        else if (travel == 0f) hidden = false
    }

    fun show() {
        travel = 0f
        hidden = false
    }
}
