package com.testhelper.app

import android.content.Context
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.util.DisplayMetrics
import android.view.WindowManager
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Screen capture for one MediaProjection session.
 *
 * Important (verified on Android 16): releasing the VirtualDisplay stops
 * the whole projection session, so the display must stay alive for the
 * entire service lifetime. Fresh frames on a static page are forced by
 * resizing the display down and back up *with a delay in between* —
 * resizing in the same instant lets the two changes coalesce into one
 * frame interval and no new frame is ever produced.
 */
class ScreenCapturer(
    context: Context,
    private val projection: MediaProjection
) {
    private val appContext = context.applicationContext
    private val windowManager =
        appContext.getSystemService(Context.WINDOW_SERVICE) as WindowManager

    private val thread = HandlerThread("capture-thread").apply { start() }
    private val handler = Handler(thread.looper)

    private var reader: ImageReader? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var width = 0
    private var height = 0
    private var densityDpi = 0

    @Volatile
    private var frameLatch: CountDownLatch? = null

    fun realMetrics(): DisplayMetrics {
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        windowManager.defaultDisplay.getRealMetrics(metrics)
        return metrics
    }

    private fun ensureDisplay() {
        val metrics = realMetrics()
        val w = metrics.widthPixels
        val h = metrics.heightPixels
        if (reader == null || w != width || h != height) {
            releaseDisplay()
            width = w
            height = h
            densityDpi = metrics.densityDpi

            val newReader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 3)
            reader = newReader
            newReader.setOnImageAvailableListener({ frameLatch?.countDown() }, handler)
            virtualDisplay = projection.createVirtualDisplay(
                "assistant-capture",
                w, h, densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                newReader.surface,
                null,
                handler
            )
        }
    }

    private fun drainStaleFrames(r: ImageReader) {
        try {
            while (true) {
                val stale = r.acquireLatestImage() ?: break
                stale.close()
            }
        } catch (_: Exception) {
        }
    }

    /** Waits for the next frame; if [discard] the frame is consumed and dropped. */
    private fun awaitFrame(r: ImageReader, timeoutMs: Long, discard: Boolean): Boolean {
        val latch = CountDownLatch(1)
        frameLatch = latch
        val ok = latch.await(timeoutMs, TimeUnit.MILLISECONDS)
        frameLatch = null
        if (ok && discard) {
            try {
                r.acquireLatestImage()?.close()
            } catch (_: Exception) {
            }
        }
        return ok
    }

    /**
     * Fastest possible grab: the newest buffered frame, no resize cycle.
     * Used by filming mode; the mirrored display buffers a fresh frame
     * whenever the screen changes (e.g. the next question appears).
     */
    fun captureFast(): Bitmap {
        ensureDisplay()
        val r = reader ?: throw AiException("Не вдалося зробити знімок екрана. Спробуйте ще раз.")
        var img = r.acquireLatestImage()
        if (img == null) {
            awaitFrame(r, 600, discard = false)
            img = r.acquireLatestImage()
        }
        val image = img
            ?: throw AiException("Не вдалося зробити знімок екрана. Спробуйте ще раз.")
        return try {
            imageToBitmap(image)
        } finally {
            image.close()
        }
    }

    private fun imageToBitmap(image: android.media.Image): Bitmap {
        val plane = image.planes[0]
        val buffer = plane.buffer
        val pixelStride = plane.pixelStride
        val rowStride = plane.rowStride
        val rowPadding = rowStride - pixelStride * width

        val bitmap = Bitmap.createBitmap(
            width + rowPadding / pixelStride,
            height,
            Bitmap.Config.ARGB_8888
        )
        buffer.rewind()
        bitmap.copyPixelsFromBuffer(buffer)

        val cropped = if (rowPadding > 0) {
            Bitmap.createBitmap(bitmap, 0, 0, width, height)
        } else {
            bitmap
        }
        if (cropped !== bitmap) bitmap.recycle()
        return cropped
    }

    fun captureFresh(onBeforeFinalFrame: () -> Unit = {}): Bitmap {
        ensureDisplay()
        val r = reader ?: throw AiException("Не вдалося зробити знімок екрана. Спробуйте ще раз.")
        val vd = virtualDisplay
            ?: throw AiException("Не вдалося зробити знімок екрана. Перезапустіть помічника.")

        val image: android.media.Image = if (Build.VERSION.SDK_INT >= 28) {
            drainStaleFrames(r)
            try {
                // Shrink, let a frame actually go through, then restore.
                vd.resize(maxOf(16, width - 8), maxOf(16, height - 8), densityDpi)
                Thread.sleep(120)
                awaitFrame(r, 500, discard = true)

                // Let the caller hide its overlay for the one final frame.
                onBeforeFinalFrame()
                Thread.sleep(60)
                vd.resize(width, height, densityDpi)
            } catch (_: Exception) {
                throw AiException("Не вдалося зробити знімок екрана. Перезапустіть помічника.")
            }
            awaitFrame(r, 2500, discard = false)
            r.acquireLatestImage()
        } else {
            // Android < 9 has no VirtualDisplay.resize(): the mirrored
            // display continuously buffers frames, so the newest buffered
            // frame is the current screen.
            r.acquireLatestImage() ?: run {
                awaitFrame(r, 1500, discard = false)
                r.acquireLatestImage()
            }
        } ?: throw AiException("Не вдалося зробити знімок екрана. Перезапустіть помічника і оберіть «Весь екран».")

        return try {
            imageToBitmap(image)
        } finally {
            image.close()
        }
    }

    fun release() {
        releaseDisplay()
        try {
            thread.quitSafely()
        } catch (_: Exception) {
        }
    }

    private fun releaseDisplay() {
        try {
            virtualDisplay?.release()
        } catch (_: Exception) {
        }
        virtualDisplay = null
        try {
            reader?.close()
        } catch (_: Exception) {
        }
        reader = null
    }
}
