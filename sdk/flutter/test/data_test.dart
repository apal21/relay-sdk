import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter_test/flutter_test.dart';
import 'package:feedbackrelay/src/data.dart';
import 'package:feedbackrelay/feedbackrelay.dart';

class _Opaque {
  int calls = 0;
  Object toJson() {
    calls++;
    throw StateError('Must not serialize custom objects.');
  }

  @override
  String toString() {
    calls++;
    throw StateError('Must not format custom objects.');
  }

  @override
  bool operator ==(Object other) =>
      throw StateError('Must use identity tracking.');
  @override
  int get hashCode => throw StateError('Must use identity tracking.');
}

void main() {
  test(
    'finite JSON remains exact and is copied, including repeated acyclic identities',
    () {
      final shared = <String, Object?>{
        'password': 'explicit value',
        'false': false,
        'zero': 0,
      };
      final input = <String, Object?>{
        'one': shared,
        'two': shared,
        'empty': '',
        'null': null,
      };
      final prepared = relayPrepareData(input);
      shared['zero'] = 9;
      expect(prepared.kind, 'data');
      expect((prepared.data as Map)['one'], {
        'password': 'explicit value',
        'false': false,
        'zero': 0,
      });
      expect((prepared.data as Map)['two'], (prepared.data as Map)['one']);
      expect(relayPrepareData('hello').data, 'hello');
      expect(relayPrepareData(Uint8List.fromList([0, 255])).data, [0, 255]);
    },
  );

  test(
    'valid JSON limits reject rather than switch to diagnostic truncation',
    () {
      expect(
        () => relayPrepareData(List.filled(65536, 'x').join()),
        throwsA(isA<RelayDataLimitException>()),
      );
      expect(
        () => relayPrepareData(List.filled(10001, null)),
        throwsA(isA<RelayDataLimitException>()),
      );
      Object? nested = null;
      for (var i = 0; i < 34; i++) {
        nested = [nested];
      }
      expect(
        () => relayPrepareData(nested),
        throwsA(isA<RelayDataLimitException>()),
      );
    },
  );

  test(
    'context is exact JSON and rejects cycles without changing its input',
    () {
      final input = <String, Object?>{
        'secret': 'explicit context',
        'nested': <Object?>[1],
      };
      final copy = relaySnapshotContext(input);
      (input['nested'] as List).add(2);
      expect(copy, {
        'secret': 'explicit context',
        'nested': [1],
      });
      final cycle = <String, Object?>{};
      cycle['self'] = cycle;
      expect(() => relaySnapshotContext(cycle), throwsFormatException);
    },
  );

  test(
    'cycles and repeated diagnostic identities use escaped JSON pointer paths',
    () {
      final shared = <String, Object?>{'value': DateTime.utc(2026)};
      final input = <String, Object?>{'a/~': shared, 'again': shared};
      input['self'] = input;
      final result = relayPrepareData(input);
      expect(result.kind, 'diagnostic');
      final value = (result.data as Map)['value'] as Map;
      expect(value['again'], {r'$ref': '#/a~1~0'});
      expect(value['self'], {r'$ref': '#'});
    },
  );

  test('non-string maps preserve entry order and valid reference paths', () {
    final input = <Object?, Object?>{1: 'one'};
    input['self'] = input;
    final value = (relayPrepareData(input).data as Map)['value'] as Map;
    expect(value[r'$type'], 'map');
    expect(value['values'], [
      [1, 'one'],
      [
        'self',
        {r'$ref': '#'},
      ],
    ]);
  });

  test('references first seen in a Set point to its emitted values', () {
    final shared = <Object?>[];
    final input = <String, Object?>{
      'set': <Object?>{shared},
      'again': shared,
    };
    final value = (relayPrepareData(input).data as Map)['value'] as Map;
    expect(value['set'], {
      r'$type': 'set',
      'values': [<Object?>[]],
    });
    expect(value['again'], {r'$ref': '#/set/values/0'});
  });

  test(
    'normalization redacts credential keys but never calls opaque serialization',
    () {
      final opaque = _Opaque();
      final result =
          relayPrepareData({
                'password': 'do-not-send',
                'apiKey': 'also-secret',
                'value': opaque,
              }).data
              as Map;
      final value = result['value'] as Map;
      expect(value['password'], {r'$type': 'redacted'});
      expect(value['apiKey'], {r'$type': 'redacted'});
      expect((value['value'] as Map)[r'$type'], 'object');
      expect(opaque.calls, 0);
      expect(jsonEncode(result), isNot(contains('do-not-send')));
    },
  );

  test(
    'exceptions retain messages and supplied stacks without a diagnostic flag',
    () {
      final stack = StackTrace.current;
      final result =
          relayPrepareData(Exception('sample failure'), stackTrace: stack).data
              as Map;
      expect(result['type'], 'error');
      expect((result['value'] as Map)['message'], contains('sample failure'));
      expect((result['value'] as Map)['stack'], contains('data_test.dart'));
      expect((relayPrepareData(double.nan).data as Map)['value'], {
        r'$type': 'number',
        'value': 'NaN',
      });
    },
  );

  test(
    'diagnostics bound bytes, nodes, entries, text and binary summaries',
    () {
      final input = <String, Object?>{
        'bytes': Uint8List(80),
        'date': DateTime.utc(2026),
      };
      for (var i = 0; i < 100; i++) {
        input['field$i'] = List.filled(10000, '雪').join();
      }
      final result = relayPrepareData(input).data as Map;
      expect(result['truncated'], true);
      expect(utf8.encode(jsonEncode(result)).length, lessThanOrEqualTo(32768));
      expect(((result['value'] as Map)['bytes'] as Map)['byteLength'], 80);
    },
  );

  test('multipart preserves repeated fields and owns appended bytes', () {
    final bytes = Uint8List.fromList([0, 255, 1]);
    final form = RelayFormData()
      ..append('tag', 'one')
      ..append('tag', 'two')
      ..appendFile('attachment', RelayFile.bytes(bytes, filename: '雪.bin'));
    bytes[0] = 99;
    final parts = form.snapshot(const RelayUploadLimits());
    expect(parts.map((part) => part.name), ['tag', 'tag', 'attachment']);
    expect(parts.last.file!.bytes, [0, 255, 1]);
  });

  test('multipart checks its remaining text budget before encoding', () {
    final exact = RelayFormData()..append('a', 'x' * 65535);
    expect(exact.snapshot(const RelayUploadLimits()), hasLength(1));
    final oversized = RelayFormData()
      ..append('a', '${String.fromCharCode(0xd800)}${'x' * 65535}');
    expect(
      () => oversized.snapshot(const RelayUploadLimits()),
      throwsA(
        isA<FormatException>().having(
          (error) => error.message,
          'message',
          'Form names and text exceed 64 KiB.',
        ),
      ),
    );
    final multibyte = RelayFormData()
      ..append('a', 'x' * 65533)
      ..append('b', '雪');
    expect(
      () => multibyte.snapshot(const RelayUploadLimits()),
      throwsFormatException,
    );
  });

  test(
    'multipart rejects reserved fields, malformed Unicode and disabled files',
    () {
      expect(
        () => (RelayFormData()..append('_relay_key', 'key')).snapshot(
          const RelayUploadLimits(),
        ),
        throwsFormatException,
      );
      expect(
        () => (RelayFormData()..append('name\r\n', 'value')).snapshot(
          const RelayUploadLimits(),
        ),
        throwsFormatException,
      );
      expect(
        () => (RelayFormData()..append('name', String.fromCharCode(0xd800)))
            .snapshot(const RelayUploadLimits()),
        throwsFormatException,
      );
      final form = RelayFormData()
        ..appendFile(
          'empty',
          RelayFile.bytes(Uint8List(0), filename: 'empty.bin'),
        );
      for (final limits in [
        const RelayUploadLimits(maxFiles: 0),
        const RelayUploadLimits(maxFileBytes: 0),
        const RelayUploadLimits(maxTotalFileBytes: 0),
      ]) {
        expect(() => form.snapshot(limits), throwsFormatException);
      }
    },
  );
}
