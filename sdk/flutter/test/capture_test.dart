import 'dart:ui' as ui;

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:feedbackrelay/feedbackrelay.dart';

void main() {
  for (final density in [1.0, 2.0, 3.0]) {
    for (final width in [400.0, 1000.0]) {
      testWidgets(
        'PNG respects density $density at width $width and replay bounds',
        (tester) async {
          tester.view.devicePixelRatio = density;
          tester.view.physicalSize = const Size(3600, 2400);
          addTearDown(tester.view.resetDevicePixelRatio);
          addTearDown(tester.view.resetPhysicalSize);
          final source = RelayCaptureSource();
          addTearDown(source.destroy);
          await tester.pumpWidget(
            Directionality(
              textDirection: TextDirection.ltr,
              child: Center(
                child: RelayCaptureBoundary(
                  source: source,
                  child: SizedBox(
                    width: width,
                    height: 200,
                    child: const ColoredBox(color: Color(0xff235096)),
                  ),
                ),
              ),
            ),
          );
          final png = await capture(tester, source);
          var ratio = density > 2 ? 2.0 : density;
          if (width * ratio > 1600) ratio = 1600 / width;
          expect(
            (png!.width, png.height),
            ((width * ratio).ceil(), (200 * ratio).ceil()),
          );
          await tester.runAsync(() async {
            final codec = await ui.instantiateImageCodec(png.bytes);
            final image = (await codec.getNextFrame()).image;
            try {
              final pixels = await image.toByteData(
                format: ui.ImageByteFormat.rawStraightRgba,
              );
              expect(pixels!.buffer.asUint8List().take(4), [35, 80, 150, 255]);
            } finally {
              image.dispose();
              codec.dispose();
            }
          });
          final raw = await capture(tester, source, raw: true, maxEdge: 720);
          expect((
            raw!.width,
            raw.height,
          ), width > 720 ? (720, 144) : (400, 200));
          expect(raw.bytes.take(4), [35, 80, 150, 255]);
          expect(tester.getSize(find.byKey(source.key)), Size(width, 200));
        },
      );
    }
  }

  for (final raw in [false, true]) {
    for (final portrait in [false, true]) {
      testWidgets(
        'fractional bounds respect the cap: raw=$raw portrait=$portrait',
        (tester) async {
          tester.view.devicePixelRatio = 2;
          tester.view.physicalSize = const Size(3600, 3600);
          addTearDown(tester.view.resetDevicePixelRatio);
          addTearDown(tester.view.resetPhysicalSize);
          final source = RelayCaptureSource();
          addTearDown(source.destroy);
          final edge = raw ? 1030.828125 : 1030.59375;
          final size = portrait ? Size(200, edge) : Size(edge, 200);
          await tester.pumpWidget(
            Directionality(
              textDirection: TextDirection.ltr,
              child: Center(
                child: RelayCaptureBoundary(
                  source: source,
                  child: SizedBox.fromSize(
                    size: size,
                    child: const ColoredBox(color: Color(0xff235096)),
                  ),
                ),
              ),
            ),
          );
          final limit = raw ? 720 : 1600;
          final frame = (await capture(
            tester,
            source,
            raw: raw,
            maxEdge: limit,
          ))!;
          expect(portrait ? frame.height : frame.width, limit);
          expect(frame.width, inInclusiveRange(1, limit));
          expect(frame.height, inInclusiveRange(1, limit));
        },
      );
    }
  }

  for (final dark in [false, true]) {
    for (final direction in TextDirection.values) {
      testWidgets(
        'painted text and responsive panels survive $direction dark=$dark',
        (tester) async {
          tester.view.devicePixelRatio = 2;
          tester.view.physicalSize = const Size(2400, 1600);
          addTearDown(tester.view.resetDevicePixelRatio);
          addTearDown(tester.view.resetPhysicalSize);
          final source = RelayCaptureSource();
          addTearDown(source.destroy);
          const panelKey = ValueKey('panel');
          final foreground = dark
              ? const Color(0xffffffff)
              : const Color(0xff111111);
          final background = dark
              ? const Color(0xff111111)
              : const Color(0xffffffff);
          for (final width in [360.0, 900.0]) {
            await tester.pumpWidget(
              Directionality(
                textDirection: direction,
                child: Center(
                  child: RelayCaptureBoundary(
                    source: source,
                    child: SizedBox(
                      width: width,
                      height: 240,
                      child: ColoredBox(
                        color: background,
                        child: Padding(
                          padding: const EdgeInsets.all(16),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                'Continue with Relay',
                                style: TextStyle(
                                  color: foreground,
                                  fontSize: 24,
                                ),
                              ),
                              const SizedBox(height: 12),
                              Expanded(
                                child: Flex(
                                  direction: width < 600
                                      ? Axis.vertical
                                      : Axis.horizontal,
                                  crossAxisAlignment:
                                      CrossAxisAlignment.stretch,
                                  children: const [
                                    Expanded(
                                      child: ColoredBox(
                                        key: panelKey,
                                        color: Color(0xff235096),
                                      ),
                                    ),
                                    SizedBox(width: 12, height: 12),
                                    Expanded(
                                      child: ColoredBox(
                                        color: Color(0xff967323),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            );
            final bounds = tester.getRect(find.byKey(source.key));
            final panel =
                tester.getCenter(find.byKey(panelKey)) - bounds.topLeft;
            final png = (await capture(tester, source))!;
            final ratio = png.width / width;
            await tester.runAsync(() async {
              final codec = await ui.instantiateImageCodec(png.bytes);
              final image = (await codec.getNextFrame()).image;
              try {
                final data = (await image.toByteData(
                  format: ui.ImageByteFormat.rawStraightRgba,
                ))!;
                final bytes = data.buffer.asUint8List(
                  data.offsetInBytes,
                  data.lengthInBytes,
                );
                final offset =
                    ((panel.dy * ratio).floor() * image.width +
                        (panel.dx * ratio).floor()) *
                    4;
                expect(bytes.skip(offset).take(4), [35, 80, 150, 255]);
                var textPixels = 0;
                final channel = dark ? 255 : 17;
                for (
                  var y = (16 * ratio).ceil();
                  y < (40 * ratio).floor();
                  y++
                ) {
                  for (
                    var x = (16 * ratio).ceil();
                    x < ((width - 16) * ratio).floor();
                    x++
                  ) {
                    final i = (y * image.width + x) * 4;
                    if (bytes[i] == channel &&
                        bytes[i + 1] == channel &&
                        bytes[i + 2] == channel)
                      textPixels++;
                  }
                }
                expect(textPixels, greaterThan(50));
              } finally {
                image.dispose();
                codec.dispose();
              }
            });
            expect(tester.getRect(find.byKey(source.key)), bounds);
            expect(
              tester.getCenter(find.byKey(panelKey)) - bounds.topLeft,
              panel,
            );
          }
        },
      );
    }
  }

  test(
    'unbound, expired and destroyed capture sources return no image',
    () async {
      final source = RelayCaptureSource();
      final deadline = DateTime.now().add(const Duration(seconds: 5));
      expect(
        await source.capture(maxEdge: 720, raw: false, deadline: deadline),
        isNull,
      );
      expect(
        await source.capture(
          maxEdge: 720,
          raw: false,
          deadline: DateTime.now(),
        ),
        isNull,
      );
      source.destroy();
      expect(
        await source.capture(maxEdge: 720, raw: false, deadline: deadline),
        isNull,
      );
    },
  );

  testWidgets(
    'capture boundary preserves layout and clear invalidates a pending frame',
    (tester) async {
      final source = RelayCaptureSource();
      await tester.pumpWidget(
        Directionality(
          textDirection: TextDirection.ltr,
          child: Center(
            child: RelayCaptureBoundary(
              source: source,
              child: const SizedBox(
                width: 400,
                height: 200,
                child: ColoredBox(color: Color(0xffaabbcc)),
              ),
            ),
          ),
        ),
      );
      expect(tester.getSize(find.byKey(source.key)), const Size(400, 200));
      final deadline = DateTime.now().add(const Duration(seconds: 5));
      final pending = source.capture(
        maxEdge: 72,
        raw: true,
        deadline: deadline,
      );
      expect(
        await source.capture(maxEdge: 72, raw: true, deadline: deadline),
        isNull,
      );
      source.clear();
      await tester.pump();
      expect(await pending, isNull);
      source.destroy();
    },
  );

  testWidgets(
    'painted Flutter content becomes bounded straight RGBA or a PNG',
    (tester) async {
      final source = RelayCaptureSource();
      await tester.pumpWidget(
        Directionality(
          textDirection: TextDirection.ltr,
          child: Center(
            child: RelayCaptureBoundary(
              source: source,
              child: const SizedBox(
                width: 400,
                height: 200,
                child: ColoredBox(color: Color(0xffaabbcc)),
              ),
            ),
          ),
        ),
      );
      Future<RelayCaptureFrame?> capture(bool raw) async {
        final result = source.capture(
          maxEdge: 72,
          raw: raw,
          deadline: DateTime.now().add(const Duration(seconds: 5)),
        );
        await tester.pump();
        return tester.runAsync<RelayCaptureFrame?>(() => result);
      }

      final rgba = await capture(true);
      expect(rgba, isNotNull);
      expect((rgba!.width, rgba.height), (72, 36));
      expect(rgba.bytes.length, 72 * 36 * 4);
      expect(rgba.bytes.take(4), [170, 187, 204, 255]);
      final png = await capture(false);
      expect(png, isNotNull);
      expect(png!.bytes.take(8), [137, 80, 78, 71, 13, 10, 26, 10]);
      source.destroy();
    },
  );
}

Future<RelayCaptureFrame?> capture(
  WidgetTester tester,
  RelayCaptureSource source, {
  int maxEdge = 1600,
  bool raw = false,
}) async {
  final pending = source.capture(
    maxEdge: maxEdge,
    raw: raw,
    deadline: DateTime.now().add(const Duration(seconds: 5)),
  );
  await tester.pump();
  return tester.runAsync<RelayCaptureFrame?>(() => pending);
}
