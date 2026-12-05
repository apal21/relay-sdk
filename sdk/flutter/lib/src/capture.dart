import 'dart:async';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/widgets.dart';

/// Pixels from the selected Flutter subtree, encoded as PNG or straight RGBA.
final class RelayCaptureFrame {
  const RelayCaptureFrame(this.bytes, this.width, this.height);

  final Uint8List bytes;
  final int width;
  final int height;
}

/// Attach [key] to one RepaintBoundary, or use [RelayCaptureBoundary].
final class RelayCaptureSource {
  final GlobalKey key = GlobalKey(debugLabel: 'RelayCapture');
  bool _busy = false;
  bool _destroyed = false;
  int _generation = 0;

  Future<RelayCaptureFrame?> capture({
    required int maxEdge,
    required bool raw,
    required DateTime deadline,
  }) async {
    if (_busy ||
        _destroyed ||
        maxEdge <= 0 ||
        !DateTime.now().isBefore(deadline)) {
      return null;
    }
    final RenderObject? initial;
    try {
      initial = key.currentContext?.findRenderObject();
    } catch (_) {
      return null;
    }
    if (initial is! RenderRepaintBoundary || !initial.attached) return null;
    final boundary = initial;
    final generation = _generation;
    bool current() =>
        !_destroyed &&
        generation == _generation &&
        DateTime.now().isBefore(deadline);
    _busy = true;
    Future<RelayCaptureFrame?> read() async {
      ui.Image? image;
      try {
        await SchedulerBinding.instance.endOfFrame;
        if (!current() ||
            !identical(key.currentContext?.findRenderObject(), boundary) ||
            !boundary.attached)
          return null;
        final size = boundary.size;
        if (!size.width.isFinite ||
            !size.height.isFinite ||
            size.width <= 0 ||
            size.height <= 0)
          return null;
        final scale = raw
            ? 1.0
            : math.min(
                2.0,
                View.maybeOf(key.currentContext!)?.devicePixelRatio ?? 1.0,
              );
        final longest = math.max(size.width, size.height);
        var ratio = math.min(scale, maxEdge / longest);
        // Flutter rounds image dimensions up; avoid a floating-point overrun.
        if ((longest * ratio).ceil() > maxEdge) {
          ratio = (maxEdge - 1e-6) / longest;
        }
        final captured = await boundary.toImage(pixelRatio: ratio);
        image = captured;
        if (!current()) return null;
        final data = await captured.toByteData(
          format: raw
              ? ui.ImageByteFormat.rawStraightRgba
              : ui.ImageByteFormat.png,
        );
        if (!current() || data == null) return null;
        return RelayCaptureFrame(
          data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes),
          captured.width,
          captured.height,
        );
      } catch (_) {
        return null;
      } finally {
        try {
          image?.dispose();
        } catch (_) {}
        // Keep the source busy until the actual renderer settles, even on timeout.
        _busy = false;
      }
    }

    return read().timeout(
      deadline.difference(DateTime.now()),
      onTimeout: () => null,
    );
  }

  void clear() => _generation++;

  void destroy() {
    if (_destroyed) return;
    _destroyed = true;
    clear();
  }
}

/// Adds a repaint boundary without drawing controls or changing layout.
final class RelayCaptureBoundary extends StatelessWidget {
  const RelayCaptureBoundary({
    super.key,
    required this.source,
    required this.child,
  });

  final RelayCaptureSource source;
  final Widget child;

  @override
  Widget build(BuildContext context) =>
      RepaintBoundary(key: source.key, child: child);
}
