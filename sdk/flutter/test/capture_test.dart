import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:feedbackrelay/feedbackrelay.dart';

void main() {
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
