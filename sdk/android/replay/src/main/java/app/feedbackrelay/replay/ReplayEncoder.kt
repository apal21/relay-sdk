package app.feedbackrelay.replay

import android.annotation.TargetApi
import android.graphics.Bitmap
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLExt
import android.opengl.EGLSurface
import android.opengl.GLES20
import android.opengl.GLUtils
import android.os.Build
import android.os.Bundle
import android.os.Looper
import android.view.Surface
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.roundToInt

internal data class ReplayFrame(val bytes: ByteArray, val timestampUs: Long, val keyframe: Boolean, val cadenceUs: Long = 100_000)

/** Owned exclusively by the recorder's background thread. */
@TargetApi(26)
internal class ReplayEncoder(val width: Int, val height: Int, private val emit: (ReplayFrame) -> Unit) : AutoCloseable {
    private val owner = Thread.currentThread()
    private var codec: MediaCodec? = null
    private var started = false
    private var inputSurface: Surface? = null
    private var display: EGLDisplay = EGL14.EGL_NO_DISPLAY
    private var context: EGLContext = EGL14.EGL_NO_CONTEXT
    private var surface: EGLSurface = EGL14.EGL_NO_SURFACE
    private var program = 0
    private var texture = 0
    private var positionLocation = -1
    private var textureLocation = -1
    private var samplerLocation = -1
    private var closed = false
    private var partial: ByteArray? = null
    private var partialSize = 0
    private var partialTimestampUs = 0L
    private var partialKeyframe = false
    private val positions = ByteBuffer.allocateDirect(8 * 4).order(ByteOrder.nativeOrder()).asFloatBuffer().apply {
        put(floatArrayOf(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f)); position(0)
    }
    private val coordinates = ByteBuffer.allocateDirect(8 * 4).order(ByteOrder.nativeOrder()).asFloatBuffer().apply {
        // Bitmap row zero is the top row; GL's lower vertices must sample its bottom row.
        put(floatArrayOf(0f, 1f, 1f, 1f, 0f, 0f, 1f, 0f)); position(0)
    }
    var format: MediaFormat? = null
        private set

    init {
        check(Looper.myLooper() != Looper.getMainLooper()) { "Replay encoding must run off the main thread." }
        require(width in 2..720 && height in 2..720 && width % 2 == 0 && height % 2 == 0) { "Replay dimensions must be even and no larger than 720 pixels." }
        var ready = false
        try {
            val settings = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
                setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
                setInteger(MediaFormat.KEY_BIT_RATE, 500_000)
                setInteger(MediaFormat.KEY_FRAME_RATE, 10)
                setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
                setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline)
                if (Build.VERSION.SDK_INT >= 29) setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0)
            }
            val hardware = if (Build.VERSION.SDK_INT >= 29) MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.firstOrNull { info ->
                try {
                    info.isEncoder && info.isHardwareAccelerated && info.supportedTypes.any { it.equals(MediaFormat.MIMETYPE_VIDEO_AVC, true) } &&
                        info.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC).isFormatSupported(settings)
                } catch (_: Exception) { false }
            }?.name else null
            val encoder = if (hardware == null) MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC) else {
                try { MediaCodec.createByCodecName(hardware) }
                catch (_: Exception) { MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC) }
            }
            codec = encoder
            encoder.configure(settings, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            inputSurface = encoder.createInputSurface()
            encoder.start(); started = true
            prepareGl(requireNotNull(inputSurface))
            ready = true
        } finally { if (!ready) close() }
    }

    fun encode(bitmap: Bitmap, timestampUs: Long) {
        checkOpen()
        require(!bitmap.isRecycled && bitmap.width > 0 && bitmap.height > 0) { "Replay bitmap is unavailable." }
        require(timestampUs >= 0 && timestampUs <= Long.MAX_VALUE / 1_000) { "Invalid replay timestamp." }
        drain()
        check(EGL14.eglMakeCurrent(display, surface, surface, context)) { "Could not activate replay EGL context." }
        GLES20.glViewport(0, 0, width, height)
        GLES20.glClearColor(0f, 0f, 0f, 1f)
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
        val scale = minOf(width.toDouble() / bitmap.width, height.toDouble() / bitmap.height)
        val drawnWidth = (bitmap.width * scale).roundToInt().coerceIn(1, width)
        val drawnHeight = (bitmap.height * scale).roundToInt().coerceIn(1, height)
        GLES20.glViewport((width - drawnWidth) / 2, (height - drawnHeight) / 2, drawnWidth, drawnHeight)
        GLES20.glUseProgram(program)
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, texture)
        GLES20.glPixelStorei(GLES20.GL_UNPACK_ALIGNMENT, 1)
        GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, bitmap, 0)
        positions.position(0); coordinates.position(0)
        GLES20.glVertexAttribPointer(positionLocation, 2, GLES20.GL_FLOAT, false, 0, positions)
        GLES20.glVertexAttribPointer(textureLocation, 2, GLES20.GL_FLOAT, false, 0, coordinates)
        GLES20.glEnableVertexAttribArray(positionLocation)
        GLES20.glEnableVertexAttribArray(textureLocation)
        GLES20.glUniform1i(samplerLocation, 0)
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
        check(GLES20.glGetError() == GLES20.GL_NO_ERROR) { "Could not draw replay frame." }
        check(EGLExt.eglPresentationTimeANDROID(display, surface, timestampUs * 1_000)) { "Could not timestamp replay frame." }
        check(EGL14.eglSwapBuffers(display, surface)) { "Could not submit replay frame." }
        drain()
    }

    fun drain() {
        checkOpen()
        val encoder = requireNotNull(codec)
        val info = MediaCodec.BufferInfo()
        while (true) {
            when (val index = encoder.dequeueOutputBuffer(info, 0)) {
                MediaCodec.INFO_TRY_AGAIN_LATER -> return
                MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    check(partial == null) { "Replay format changed during an incomplete frame." }
                    format = encoder.outputFormat
                }
                MediaCodec.INFO_OUTPUT_BUFFERS_CHANGED -> Unit
                else -> {
                    check(index >= 0) { "Unexpected replay encoder output." }
                    try {
                        if ((info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) continue
                        check(info.size >= 0 && info.size <= MAX_FRAME_BYTES && info.offset >= 0) { "Replay frame exceeds its byte limit." }
                        val incomplete = (info.flags and MediaCodec.BUFFER_FLAG_PARTIAL_FRAME) != 0
                        val keyframe = (info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0
                        if (info.size == 0 && partial == null && !incomplete) continue
                        val bytes = if (partial != null || incomplete) {
                            if (partial == null) {
                                partial = ByteArray(MAX_FRAME_BYTES); partialTimestampUs = info.presentationTimeUs; partialKeyframe = false
                            }
                            check(partialTimestampUs == info.presentationTimeUs && partialSize.toLong() + info.size <= MAX_FRAME_BYTES) { "Invalid or oversized incomplete replay frame." }
                            partialKeyframe = partialKeyframe || keyframe
                            copyOutput(encoder, index, info, requireNotNull(partial), partialSize)
                            partialSize += info.size
                            if (incomplete) continue
                            requireNotNull(partial).copyOf(partialSize).also {
                                partial?.fill(0); partial = null; partialSize = 0
                            }
                        } else ByteArray(info.size).also { copyOutput(encoder, index, info, it, 0) }
                        var delivered = false
                        try {
                            emit(ReplayFrame(bytes, info.presentationTimeUs, keyframe || partialKeyframe))
                            delivered = true
                        } finally { if (!delivered) bytes.fill(0); partialKeyframe = false }
                    } finally { encoder.releaseOutputBuffer(index, false) }
                }
            }
        }
    }

    fun requestKeyframe() {
        checkOpen()
        requireNotNull(codec).setParameters(Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0) })
    }

    private fun copyOutput(encoder: MediaCodec, index: Int, info: MediaCodec.BufferInfo, destination: ByteArray, offset: Int) {
        if (info.size == 0) return
        val output = requireNotNull(encoder.getOutputBuffer(index)).duplicate()
        val end = info.offset.toLong() + info.size
        check(end <= output.capacity()) { "Invalid replay output buffer bounds." }
        output.limit(end.toInt()); output.position(info.offset)
        output.get(destination, offset, info.size)
    }

    private fun prepareGl(input: Surface) {
        display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
        check(display != EGL14.EGL_NO_DISPLAY && EGL14.eglInitialize(display, IntArray(2), 0, IntArray(2), 0)) { "Could not initialize replay EGL display." }
        val configs = arrayOfNulls<EGLConfig>(1)
        val count = IntArray(1)
        val attributes = intArrayOf(EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8,
            EGL14.EGL_ALPHA_SIZE, 8, EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
            EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT, 0x3142, 1, EGL14.EGL_NONE)
        check(EGL14.eglChooseConfig(display, attributes, 0, configs, 0, 1, count, 0) && count[0] > 0) { "No recordable replay EGL configuration." }
        val config = requireNotNull(configs[0])
        context = EGL14.eglCreateContext(display, config, EGL14.EGL_NO_CONTEXT, intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE), 0)
        check(context != EGL14.EGL_NO_CONTEXT) { "Could not create replay EGL context." }
        surface = EGL14.eglCreateWindowSurface(display, config, input, intArrayOf(EGL14.EGL_NONE), 0)
        check(surface != EGL14.EGL_NO_SURFACE && EGL14.eglMakeCurrent(display, surface, surface, context)) { "Could not create replay EGL surface." }
        val vertex = compileShader(GLES20.GL_VERTEX_SHADER, "attribute vec2 position; attribute vec2 coordinate; varying vec2 uv; void main() { gl_Position = vec4(position, 0.0, 1.0); uv = coordinate; }")
        var fragment = 0
        try {
            fragment = compileShader(GLES20.GL_FRAGMENT_SHADER, "precision mediump float; varying vec2 uv; uniform sampler2D image; void main() { gl_FragColor = texture2D(image, uv); }")
            program = GLES20.glCreateProgram()
            check(program != 0) { "Could not create replay GL program." }
            GLES20.glAttachShader(program, vertex); GLES20.glAttachShader(program, fragment); GLES20.glLinkProgram(program)
            val linked = IntArray(1); GLES20.glGetProgramiv(program, GLES20.GL_LINK_STATUS, linked, 0)
            check(linked[0] != 0) { "Could not link replay GL program: ${GLES20.glGetProgramInfoLog(program)}" }
        } finally { GLES20.glDeleteShader(vertex); if (fragment != 0) GLES20.glDeleteShader(fragment) }
        positionLocation = GLES20.glGetAttribLocation(program, "position")
        textureLocation = GLES20.glGetAttribLocation(program, "coordinate")
        samplerLocation = GLES20.glGetUniformLocation(program, "image")
        check(positionLocation >= 0 && textureLocation >= 0 && samplerLocation >= 0) { "Replay GL shader inputs are unavailable." }
        val textures = IntArray(1); GLES20.glGenTextures(1, textures, 0); texture = textures[0]
        check(texture != 0) { "Could not create replay texture." }
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, texture)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
        check(GLES20.glGetError() == GLES20.GL_NO_ERROR) { "Could not initialize replay GL texture." }
    }

    private fun compileShader(type: Int, source: String): Int {
        val shader = GLES20.glCreateShader(type)
        check(shader != 0) { "Could not create replay GL shader." }
        var compiled = false
        try {
            GLES20.glShaderSource(shader, source); GLES20.glCompileShader(shader)
            val status = IntArray(1); GLES20.glGetShaderiv(shader, GLES20.GL_COMPILE_STATUS, status, 0)
            check(status[0] != 0) { "Could not compile replay GL shader: ${GLES20.glGetShaderInfoLog(shader)}" }
            compiled = true
            return shader
        } finally { if (!compiled) GLES20.glDeleteShader(shader) }
    }

    private fun checkOpen() {
        check(Thread.currentThread() === owner) { "Replay encoder must stay on its owner thread." }
        check(!closed) { "Replay encoder is closed." }
    }

    override fun close() {
        check(Thread.currentThread() === owner) { "Replay encoder must close on its owner thread." }
        if (closed) return
        closed = true
        partial?.fill(0); partial = null; partialSize = 0
        try {
            if (display != EGL14.EGL_NO_DISPLAY && context != EGL14.EGL_NO_CONTEXT && surface != EGL14.EGL_NO_SURFACE && EGL14.eglMakeCurrent(display, surface, surface, context)) {
                if (texture != 0) GLES20.glDeleteTextures(1, intArrayOf(texture), 0)
                if (program != 0) GLES20.glDeleteProgram(program)
            }
        } catch (_: Exception) { }
        finally {
            try {
                if (display != EGL14.EGL_NO_DISPLAY) {
                    try { EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT) } catch (_: Exception) { }
                    try { if (surface != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(display, surface) } catch (_: Exception) { }
                    try { if (context != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(display, context) } catch (_: Exception) { }
                    try { EGL14.eglReleaseThread() } catch (_: Exception) { }
                    try { EGL14.eglTerminate(display) } catch (_: Exception) { }
                }
            } finally {
                try { inputSurface?.release() } catch (_: Exception) { }
                finally {
                    val encoder = codec; codec = null; inputSurface = null
                    if (encoder != null) {
                        try { if (started) encoder.stop() } catch (_: Exception) { }
                        finally { try { encoder.release() } catch (_: Exception) { } }
                    }
                }
            }
        }
    }

    companion object { private const val MAX_FRAME_BYTES = 2 * 1024 * 1024 }
}
