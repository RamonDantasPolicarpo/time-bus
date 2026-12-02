package com.timebus.df.ui

import android.content.Context
import android.content.res.Configuration
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import com.timebus.df.domain.NivelConfianca

data class TimeBusColors(
    val isDark: Boolean,
    val bg: Color,
    val surface: Color,
    val surfaceVariant: Color,
    val border: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val textMuted: Color,
    val green: Color,
    val amber: Color,
    val red: Color
)

private val DarkPalette = TimeBusColors(
    isDark = true,
    bg = Color(0xFF141518),
    surface = Color(0xFF1E2025),
    surfaceVariant = Color(0xFF272A30),
    border = Color(0xFF32363F),
    textPrimary = Color(0xFFF4F4F5),
    textSecondary = Color(0xFFA1A1AA),
    textMuted = Color(0xFF71717A),
    green = Color(0xFF22C55E),
    amber = Color(0xFFF59E0B),
    red = Color(0xFFEF4444)
)

private val LightPalette = TimeBusColors(
    isDark = false,
    bg = Color(0xFFF4F4F6),
    surface = Color(0xFFFFFFFF),
    surfaceVariant = Color(0xFFEAECEF),
    border = Color(0xFFD4D4D8),
    textPrimary = Color(0xFF18181B),
    textSecondary = Color(0xFF52525B),
    textMuted = Color(0xFF71717A),
    green = Color(0xFF16A34A),
    amber = Color(0xFFD97706),
    red = Color(0xFFDC2626)
)

@Composable
fun rememberTimeBusColors(): TimeBusColors =
    if (isSystemInDarkTheme()) DarkPalette else LightPalette

object SemanticColors {
    fun palette(isDark: Boolean): TimeBusColors =
        if (isDark) DarkPalette else LightPalette

    fun isSystemDark(context: Context): Boolean {
        val mode = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        return mode == Configuration.UI_MODE_NIGHT_YES
    }

    /**
     * Escala progressiva de proximidade:
     * - < 1 min: Vermelho (na parada)
     * - 1–4 min: Âmbar (chegando)
     * - >= 5 min: Verde bem vivo (em rota / próximo)
     */
    fun proximityColor(remainingMin: Long, isDark: Boolean): Color {
        val p = palette(isDark)
        return when {
            remainingMin < 1L -> p.red
            remainingMin <= 4L -> p.amber
            else -> p.green
        }
    }

    fun proximityColorArgb(remainingMin: Long, context: Context): Int =
        proximityColor(remainingMin, isSystemDark(context)).toArgb()

    fun confiancaColor(confianca: NivelConfianca?, isDark: Boolean): Color {
        val p = palette(isDark)
        return when (confianca) {
            NivelConfianca.AO_VIVO -> p.green
            NivelConfianca.SINAL_FRACO -> p.amber
            NivelConfianca.ESTIMADO_SEM_GPS -> p.textSecondary
            NivelConfianca.HORARIO_PROGRAMADO -> p.textMuted
            null -> p.red
        }
    }

    fun confiancaColorArgb(confianca: NivelConfianca?, context: Context): Int =
        confiancaColor(confianca, isSystemDark(context)).toArgb()
}
