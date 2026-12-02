import 'dart:async';
import 'dart:math';
import 'dart:typed_data';
import 'capture.dart';
import 'data.dart';
import 'http_io.dart' if (dart.library.js_interop) 'http_web.dart';
import 'models.dart';
import 'multipart.dart';
import 'platform.dart';
import 'platform_api.dart';
import 'replay_api.dart';
import 'transport.dart';

void _quiet(Future<void> Function() action) {
  try {
    action().then<void>((_) {}, onError: (Object _, StackTrace __) {});
  } catch (_) {}
}

String _uuid() {
  final random = Random.secure();
  final bytes = List<int>.generate(16, (_) => random.nextInt(256));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  final text = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
  return '${text.substring(0, 8)}-${text.substring(8, 12)}-${text.substring(12, 16)}-${text.substring(16, 20)}-${text.substring(20)}';
}

final class RelayClient {
  RelayClient({
    required this.teamId,
    required this.relayId,
    required this.publishableKey,
    this.baseUrl = 'https://api.feedbackrelay.app',
    this.appId,
    this.appVersion,
    this.appBuild,
    Map<String, Object?> context = const {},
    this.screenshot = true,
    this.uploadLimits = const RelayUploadLimits(),
    RelayReplayProvider? replay,
    this.captureSource,
  }) : _driver = createRelayPlatformDriver(),
       _replay = replay {
    if (teamId.length > 128 ||
        teamId.trim().isEmpty ||
        teamId == '.' ||
        teamId == '..' ||
        relayId.trim().isEmpty ||
        relayId.length > 128 ||
        relayId == '.' ||
        relayId == '..' ||
        publishableKey.isEmpty ||
        publishableKey.length > 4096 ||
        publishableKey.codeUnits.any((c) => c < 33 || c > 126) ||
        (appId != null && appId!.trim().isEmpty) ||
        baseUrl.length > 8192 ||
        [
          appId,
          appVersion,
          appBuild,
        ].any((value) => value != null && value.length > 1024)) {
      throw ArgumentError(
        'Relay requires valid team/relay identifiers and a visible-ASCII publishable key.',
      );
    }
    validateUnicode(teamId);
    validateUnicode(relayId);
    for (final value in [appId, appVersion, appBuild]) {
      if (value != null) validateUnicode(value);
    }
    relayHttpUri(baseUrl, base: true);
    validateUploadLimits(uploadLimits);
    _context = relaySnapshotContext(context);
    if (replay != null) {
      _attachment = (appId == null ? _inferIdentity() : Future.value(appId!))
          .then((identity) {
            if (_destroyed)
              throw const RelaySendException(
                'destroyed',
                'This client was destroyed.',
              );
            return replay.attach(_scope(identity));
          })
          .then((attachment) {
            _resolvedAttachment = attachment;
            return attachment;
          });
      _quiet(() async {
        await _attachment;
      });
    }
  }
  final String teamId, relayId, publishableKey, baseUrl;
  final String? appId, appVersion, appBuild;
  final bool screenshot;
  final RelayUploadLimits uploadLimits;
  final RelayCaptureSource? captureSource;
  final RelayPlatformDriver _driver;
  final RelayReplayProvider? _replay;
  Future<RelayReplayAttachment>? _attachment;
  RelayReplayAttachment? _resolvedAttachment;
  Future<void> _captureTail = Future.value();
  final _active = <String, RelayCancellationToken>{};
  final _captureCeilings = <String, bool>{};
  Map<String, Object?> _context = {};
  bool _destroyed = false;

  RelayReplayScope _scope(String identity) => RelayReplayScope(
    baseUrl: baseUrl,
    teamId: teamId,
    relayId: relayId,
    publishableKey: publishableKey,
    appId: identity,
    enabled: screenshot,
  );

  Future<String> _inferIdentity() async {
    final operation = _uuid();
    try {
      return ((await _metadata(operation))['app'] as Map)['id'] as String;
    } finally {
      _quiet(() => _driver.release(operation));
    }
  }

  Future<Map<String, Object?>> _metadata(String operation) async {
    Map<String, Object?> raw = {};
    try {
      raw = relaySnapshotContext(
        await _driver
            .collect(
              operation,
              appId: appId,
              appVersion: appVersion,
              appBuild: appBuild,
            )
            .timeout(const Duration(seconds: 2)),
      );
    } catch (_) {}
    final app = raw['app'] is Map
        ? Map<String, Object?>.from(raw['app'] as Map)
        : <String, Object?>{};
    app['id'] =
        appId ??
        (app['id'] is String && (app['id'] as String).isNotEmpty
            ? app['id']
            : 'unknown');
    if (appVersion != null) app['version'] = appVersion;
    if (appBuild != null) app['build'] = appBuild;
    return {
      'app': app,
      'device': raw['device'] is Map ? raw['device'] : <String, Object?>{},
    };
  }

  void setContext(Map<String, Object?> context) {
    if (_destroyed)
      throw const RelaySendException('destroyed', 'This client was destroyed.');
    _context = relaySnapshotContext(context);
  }

  void clearContext() => _context = {};
  void destroy() {
    if (_destroyed) return;
    _destroyed = true;
    _context = {};
    _captureCeilings.clear();
    for (final token in _active.values.toList()) {
      token.cancel();
    }
    if (_attachment case final attachment?)
      _quiet(() async {
        await (await attachment).detach();
      });
  }

  Future<RelayReceipt> send(
    Object? data, {
    String? submissionId,
    Map<String, Object?>? context,
    bool? screenshot,
    StackTrace? stackTrace,
    RelayCancellationToken? cancellation,
    void Function(RelayCollected)? onCollected,
  }) {
    final result = _send(
      data,
      submissionId: submissionId,
      context: context,
      screenshot: screenshot,
      stackTrace: stackTrace,
      cancellation: cancellation,
      onCollected: onCollected,
    );
    result.then<void>((_) {}, onError: (Object _, StackTrace __) {});
    return result;
  }

  Future<RelayReceipt> _send(
    Object? input, {
    String? submissionId,
    Map<String, Object?>? context,
    bool? screenshot,
    StackTrace? stackTrace,
    RelayCancellationToken? cancellation,
    void Function(RelayCollected)? onCollected,
  }) async {
    final invokedAt = DateTime.now().toUtc();
    final id = submissionId ?? _uuid();
    final operation = _uuid();
    final token = RelayCancellationToken();
    final unlinkCancellation = cancellation?.listen(token.cancel);
    RelayTransport? transport;
    Future<RelayReplayLease?>? frozen;
    void Function()? remove;
    var phase = 'invalid-data';
    var registered = false;
    try {
      if (!RegExp(
        r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        caseSensitive: false,
      ).hasMatch(id)) {
        throw RelaySendException(
          'invalid-options',
          'submissionId must be a UUID.',
          submissionId: id,
        );
      }
      if (_destroyed)
        throw RelaySendException(
          'destroyed',
          'This client was destroyed.',
          submissionId: id,
        );
      token.check(id);
      if (_active.length >= 4)
        throw RelaySendException(
          'busy',
          'Four Relay sends are already active.',
          submissionId: id,
        );
      _active[operation] = token;
      registered = true;
      final originallyAllowed = submissionId == null
          ? this.screenshot && screenshot != false
          : _captureCeilings[id] == true;
      if (submissionId == null) {
        if (_captureCeilings.length >= 64)
          _captureCeilings.remove(_captureCeilings.keys.first);
        _captureCeilings[id] = originallyAllowed;
      }
      final allowed =
          originallyAllowed && this.screenshot && screenshot != false;
      // Dispatch a ready recorder before inspecting user objects.
      frozen = _freeze(id, invokedAt, submissionId != null, allowed, token);
      final copiedContext = relaySnapshotContext(context ?? _context);
      final form = input is RelayFormData
          ? input
          : input is RelayFile
          ? (RelayFormData()..appendFile('file', input))
          : null;
      var parts = form?.snapshot(uploadLimits);
      final prepared = form == null
          ? relayPrepareData(input, stackTrace: stackTrace)
          : const RelayPreparedData('data', null);
      remove = token.listen(() {
        transport?.close();
        _quiet(() => _driver.release(operation));
      });
      final metadata = await _metadata(operation);
      token.check(id);
      if (parts != null) {
        final uris = parts
            .where((part) => part.file?.uri != null)
            .map((part) => part.file!.uri!)
            .toList();
        if (uris.isNotEmpty) {
          final resolved = await _driver
              .inspectFiles(operation, uris, uploadLimits)
              .timeout(const Duration(seconds: 5));
          if (resolved.length != uris.length)
            throw const FormatException('Invalid file preparation result.');
          var index = 0;
          parts = parts.map((part) {
            if (part.file?.uri == null) return part;
            final info = resolved[index++];
            if (info.uri.scheme != 'file')
              throw const FormatException(
                'Native files must resolve to private file URIs.',
              );
            return RelayPart.file(
              part.name,
              RelayFile.uri(
                info.uri,
                filename: part.file!.filename,
                mimeType: part.file!.mimeType,
              ),
              info.byteSize,
            );
          }).toList();
        }
        validateFileSizes(parts, uploadLimits);
      }
      token.check(id);
      RelayImage? image;
      if (_replay == null && allowed)
        image = await _capture(
          operation,
          invokedAt.add(const Duration(seconds: 5)),
          token,
        );
      token.check(id);
      if (image != null && image.byteSize > 8388608)
        throw RelaySendException(
          'screenshot-too-large',
          'Screenshot exceeds 8 MiB. Retry without capture and with the same submissionId.',
          submissionId: id,
        );
      if (image != null &&
          (image.width <= 0 ||
              image.height <= 0 ||
              image.byteSize <= 0 ||
              (image.bytes == null && image.uri?.scheme != 'file') ||
              (image.bytes != null && image.bytes!.length != image.byteSize)))
        image = null;
      final body = <String, Object?>{
        'schemaVersion': 2,
        'submissionId': id,
        'invokedAt': invokedAt.toIso8601String(),
        'kind': prepared.kind,
        if (parts == null) 'data': prepared.data,
        ...metadata,
        'sdk': {
          'name': 'feedbackrelay',
          'version': '0.1.0',
          'platform': 'flutter',
        },
        'context': copiedContext,
        if (image != null) 'screenshot': image.toJson(),
      };
      if (relayJsonBytes(body) > 131072)
        throw const FormatException('Relay submission exceeds 128 KiB.');
      if (onCollected != null) {
        Uint8List? preview;
        if (image?.bytes case final bytes?) {
          preview = Uint8List.fromList(bytes);
        } else if (image?.uri case final uri?) {
          try {
            preview = await relayReadFile(
              uri,
              image!.byteSize,
              8388608,
            ).timeout(const Duration(seconds: 2));
          } catch (_) {}
        }
        token.check(id);
        final json = relayJsonEncode({
          'submission': body,
          if (parts != null)
            'formData': parts.map((part) => part.preview()).toList(),
        });
        try {
          final dynamic observer = onCollected;
          final Object? result = observer(RelayCollected(json, preview));
          if (result is Future)
            _quiet(() async {
              await result;
            });
        } catch (_) {}
      }
      token.check(id);
      phase = 'delivery';
      transport = RelayTransport(
        _scope((metadata['app'] as Map)['id'] as String),
      );
      RelayReceipt? receipt;
      if (image != null) {
        final ticket = await transport.post('/uploads', {
          'submissionId': id,
          'screenshot': image.toJson(),
        }, cancellation: token);
        receipt = relayReceipt(ticket, id);
        if (receipt == null) {
          final uploadId = ticket['uploadId'];
          final url = ticket['url'];
          final expiry = ticket['expiresAt'];
          final fields = ticket['fields'];
          if (uploadId is! String ||
              uploadId.isEmpty ||
              uploadId.length > 128 ||
              url is! String ||
              expiry is! String ||
              DateTime.tryParse(expiry)?.isAfter(DateTime.now()) != true ||
              fields is! Map ||
              fields.values.any((v) => v is! String)) {
            throw const FormatException('Invalid screenshot upload ticket.');
          }
          final file = image.bytes != null
              ? relayOwnedBytes(image.bytes!, '$id.png', 'image/png')
              : RelayFile.uri(
                  image.uri!,
                  filename: '$id.png',
                  mimeType: 'image/png',
                );
          await transport.uploadMultipart(
            url: url,
            fields: Map<String, String>.from(fields),
            file: file,
            byteSize: image.byteSize,
            cancellation: token,
          );
          body['uploadId'] = uploadId;
        }
      }
      token.check(id);
      receipt ??= relayReceipt(
        await transport.post('', body, cancellation: token, parts: parts),
        id,
      );
      if (receipt == null)
        throw const FormatException('Missing Relay receipt.');
      final accepted = receipt;
      _quiet(() async {
        final lease = await frozen;
        if (lease != null) {
          if (_destroyed) {
            await lease.cancel();
          } else {
            await lease.accepted(accepted);
          }
        }
      });
      return receipt;
    } catch (error) {
      if (phase != 'delivery' || token.isCancelled || _destroyed) {
        _quiet(() async {
          final lease = await frozen;
          await lease?.cancel();
        });
      }
      if (token.isCancelled || _destroyed) {
        throw RelaySendException(
          _destroyed && !registered ? 'destroyed' : 'cancelled',
          'Relay send was cancelled. It may already have been accepted.',
          submissionId: id,
        );
      }
      if (error is RelaySendException)
        throw RelaySendException(error.code, error.message, submissionId: id);
      throw RelaySendException(
        phase,
        phase == 'delivery'
            ? 'Could not deliver the submission. Retry with the same submissionId.'
            : 'Data, context or files exceed the supported limits or contain invalid values.',
        submissionId: id,
      );
    } finally {
      unlinkCancellation?.call();
      remove?.call();
      transport?.close();
      if (registered) {
        _active.remove(operation);
        _quiet(() => _driver.release(operation));
      }
    }
  }

  Future<RelayReplayLease?> _freeze(
    String id,
    DateTime invokedAt,
    bool retry,
    bool allowed,
    RelayCancellationToken token,
  ) async {
    if (_attachment == null) return null;
    try {
      final attachment =
          _resolvedAttachment ??
          await _attachment!.timeout(const Duration(seconds: 2));
      if (_destroyed || token.isCancelled) return null;
      var expired = false;
      return await attachment
          .freeze(id, invokedAt: invokedAt, isRetry: retry, allowed: allowed)
          .then<RelayReplayLease?>((lease) {
            if (expired || _destroyed || token.isCancelled) {
              _quiet(lease.cancel);
              return null;
            }
            return lease;
          })
          .timeout(
            const Duration(seconds: 5),
            onTimeout: () {
              expired = true;
              return null;
            },
          );
    } catch (_) {
      return null;
    }
  }

  Future<RelayImage?> _capture(
    String operation,
    DateTime deadline,
    RelayCancellationToken token,
  ) async {
    final work = _captureTail.then((_) async {
      if (token.isCancelled ||
          !_active.containsKey(operation) ||
          !deadline.isAfter(DateTime.now()))
        return null;
      try {
        return await _driver
            .capture(operation, deadline, captureSource)
            .timeout(
              deadline.difference(DateTime.now()),
              onTimeout: () => null,
            );
      } catch (_) {
        return null;
      }
    });
    _captureTail = work.then<void>(
      (_) {},
      onError: (Object _, StackTrace __) {},
    );
    final remaining = deadline.difference(DateTime.now());
    if (remaining <= Duration.zero) return null;
    return work.timeout(remaining, onTimeout: () => null);
  }
}
