import 'dart:collection';
import 'dart:convert';
import 'dart:typed_data';

const relayDataLimit = 65536;
final _sensitive = RegExp(
  r'password|passwd|secret|token$|authorization|cookie|api.?key|private.?key',
  caseSensitive: false,
);

final class RelayDataLimitException implements Exception {}

final class RelayPreparedData {
  const RelayPreparedData(this.kind, this.data);
  final String kind;
  final Object? data;
}

String relayJsonEncode(Object? value) => jsonEncode(
  value,
  toEncodable: (_) => throw const FormatException('Unsupported JSON value.'),
);
int relayJsonBytes(Object? value) => utf8.encode(relayJsonEncode(value)).length;

Object? _copyJson(Object? input) {
  final active = HashSet<Object>.identity();
  var nodes = 0;
  var bytes = 0;
  void add(int count) {
    bytes += count;
    if (bytes > relayDataLimit) throw RelayDataLimitException();
  }

  int textSize(String value) {
    if (value.length > relayDataLimit) throw RelayDataLimitException();
    return relayJsonBytes(value);
  }

  Object? copy(Object? value, int depth) {
    if (++nodes > 10000 || depth > 32) throw RelayDataLimitException();
    if (value == null) {
      add(4);
      return value;
    }
    if (value is bool) {
      add(value ? 4 : 5);
      return value;
    }
    if (value is String) {
      add(textSize(value));
      return value;
    }
    if (value is num && value.isFinite) {
      add(relayJsonBytes(value));
      return value;
    }
    if (value is! List && value is! Map)
      throw const FormatException('Not an exact JSON value.');
    if (!active.add(value)) throw const FormatException('Circular JSON value.');
    try {
      add(2);
      if (value is List) {
        if (value.length > 10000 - nodes) throw RelayDataLimitException();
        final result = <Object?>[];
        for (final entry in value) {
          if (result.isNotEmpty) add(1);
          result.add(copy(entry, depth + 1));
        }
        return result;
      }
      final result = <String, Object?>{};
      for (final entry in (value as Map).entries) {
        if (entry.key is! String)
          throw const FormatException('JSON keys must be strings.');
        add(textSize(entry.key as String) + 1 + (result.isEmpty ? 0 : 1));
        result[entry.key as String] = copy(entry.value, depth + 1);
      }
      return result;
    } finally {
      active.remove(value);
    }
  }

  return copy(input, 0);
}

Map<String, Object?> relaySnapshotContext(Map<String, Object?> input) =>
    _copyJson(input) as Map<String, Object?>;

RelayPreparedData relayPrepareData(Object? input, {StackTrace? stackTrace}) {
  try {
    return RelayPreparedData('data', _copyJson(input));
  } on RelayDataLimitException {
    rethrow;
  } catch (_) {
    return RelayPreparedData('diagnostic', _diagnostic(input, stackTrace));
  }
}

Map<String, Object?> _diagnostic(Object? input, StackTrace? suppliedStack) {
  final seen = HashMap<Object, String>.identity();
  final clock = Stopwatch()..start();
  var nodes = 0;
  var remaining = 24576;
  var truncated = false;
  bool full() =>
      remaining < 256 || nodes >= 500 || clock.elapsedMilliseconds > 25;
  Map<String, Object?> marker(String type) {
    remaining -= 32;
    return {r'$type': type};
  }

  String trim(String value, [int limit = 8192]) {
    var end = value.length < limit ? value.length : limit;
    while (end > 0 && utf8.encode(value.substring(0, end)).length > limit) {
      end = (end * .75).floor();
    }
    if (end > 0 &&
        value.codeUnitAt(end - 1) >= 0xd800 &&
        value.codeUnitAt(end - 1) <= 0xdbff)
      end--;
    if (end < value.length) truncated = true;
    return value.substring(0, end);
  }

  Object? leaf(Object? value) {
    final size = relayJsonBytes(value);
    if (size > remaining) {
      truncated = true;
      return marker('truncated');
    }
    remaining -= size;
    return value;
  }

  String pathKey(String value) =>
      value.replaceAll('~', '~0').replaceAll('/', '~1');
  Object? walk(Object? value, String path, int depth) {
    if (++nodes > 500 || depth > 8 || full()) {
      truncated = true;
      return marker('truncated');
    }
    if (value == null || value is bool) return leaf(value);
    if (value is String) return leaf(trim(value));
    if (value is num)
      return leaf(
        value.isFinite
            ? value
            : {r'$type': 'number', 'value': value.toString()},
      );
    if (value is BigInt) {
      if (value.bitLength > 3322) {
        truncated = true;
        return marker('bigint-too-large');
      }
      return leaf({r'$type': 'bigint', 'value': value.toString()});
    }
    final previous = seen[value];
    if (previous != null) return leaf({r'$ref': previous});
    seen[value] = path;
    try {
      if (value is DateTime)
        return leaf({
          r'$type': 'date',
          'value': value.toUtc().toIso8601String(),
        });
      if (value is Uri)
        return leaf({r'$type': 'uri', 'value': trim(value.toString())});
      if (value is TypedData)
        return leaf({r'$type': 'bytes', 'byteLength': value.lengthInBytes});
      if (value is StackTrace)
        return leaf({r'$type': 'stack', 'value': trim(value.toString())});
      if (value is Error || value is Exception) {
        final result = <String, Object?>{
          r'$type': 'error',
          'name': trim(Error.safeToString(value), 128),
        };
        try {
          result['message'] = leaf(trim(value.toString()));
        } catch (_) {
          result['message'] = marker('unavailable');
        }
        try {
          final stack =
              suppliedStack ?? (value is Error ? value.stackTrace : null);
          if (stack != null) result['stack'] = leaf(trim(stack.toString()));
        } catch (_) {
          result['stack'] = marker('unavailable');
        }
        return result;
      }
      if (value is List || value is Set) {
        final result = <Object?>[];
        final valuesPath = value is Set ? '$path/values' : path;
        remaining -= 16;
        for (final entry in value as Iterable) {
          if (result.length >= 50 || full()) {
            truncated = true;
            result.add(marker('truncated'));
            break;
          }
          result.add(walk(entry, '$valuesPath/${result.length}', depth + 1));
        }
        return value is Set ? {r'$type': 'set', 'values': result} : result;
      }
      if (value is Map) {
        final result = <String, Object?>{};
        final entries = <Object?>[];
        final source = value.entries.take(51).toList();
        final stringKeys = source.every((entry) => entry.key is String);
        var count = 0;
        remaining -= 32;
        for (final entry in source) {
          if (count++ >= 50 || full()) {
            truncated = true;
            result[r'$truncated'] = true;
            break;
          }
          final key = entry.key;
          if (key is String) {
            if (key.length > 128) {
              truncated = true;
              continue;
            }
            remaining -= relayJsonBytes(key) + 2;
            final target = stringKeys
                ? '$path/${pathKey(key)}'
                : '$path/values/${entries.length}/1';
            final normalized = _sensitive.hasMatch(key)
                ? marker('redacted')
                : walk(entry.value, target, depth + 1);
            result[key] = normalized;
            entries.add([key, normalized]);
          } else {
            entries.add([
              walk(key, '$path/values/${entries.length}/0', depth + 1),
              walk(entry.value, '$path/values/${entries.length}/1', depth + 1),
            ]);
          }
        }
        return stringKeys ? result : {r'$type': 'map', 'values': entries};
      }
      return leaf({
        r'$type': 'object',
        'description': trim(Error.safeToString(value), 128),
      });
    } catch (_) {
      return marker('unavailable');
    }
  }

  final type = input is Error || input is Exception
      ? 'error'
      : input is List
      ? 'array'
      : 'object';
  Object? value;
  try {
    value = walk(input, '#', 0);
  } catch (_) {
    value = {r'$type': 'unavailable'};
  }
  var result = <String, Object?>{
    'type': type,
    'value': value,
    'truncated': truncated,
  };
  if (relayJsonBytes(result) > 32768)
    result = {
      'type': type,
      'value': {r'$type': 'truncated', 'reason': 'byte-limit'},
      'truncated': true,
    };
  return result;
}
