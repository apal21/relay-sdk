import 'dart:async';
import 'dart:convert';
import 'package:feedbackrelay/feedbackrelay.dart';
import 'package:flutter/foundation.dart';
import 'backend.dart';
import 'backend_api.dart';
import 'delivery.dart';

typedef ReplayDelivery =
    Future<void> Function(
      RelayReplayScope,
      String,
      Map<String, Object?>,
      RelayCancellationToken,
      DateTime,
    );

/// A borrowed local clip. Its URI expires on release, clear, destroy or after 60 seconds.
final class RelayReplayPreview {
  RelayReplayPreview._(Map<String, Object?> value, this._release)
    : uri = value['uri'] is String
          ? Uri.tryParse(value['uri'] as String)
          : null,
      omitted = value['omitted'] as String?,
      byteSize = value['byteSize'] as int? ?? 0,
      width = value['width'] as int? ?? 0,
      height = value['height'] as int? ?? 0,
      durationMs = value['durationMs'] as int? ?? 0,
      startedBeforeEventMs = value['startedBeforeEventMs'] as int? ?? 0,
      endedBeforeEventMs = value['endedBeforeEventMs'] as int? ?? 0;
  final Uri? uri;
  final String? omitted;
  final int byteSize,
      width,
      height,
      durationMs,
      startedBeforeEventMs,
      endedBeforeEventMs;
  final Future<void> Function() _release;
  Future<void> release() => _release();
}

/// Optional, shared ten-second replay using local FPS settings and system encoders.
final class RelayReplayRecorder implements RelayReplayProvider {
  RelayReplayRecorder({Object fps = 'auto', RelayCaptureSource? captureSource})
    : this._(
        createReplayBackend(captureSource: captureSource),
        fps,
        kIsWeb,
        sendReplay,
      );

  @visibleForTesting
  RelayReplayRecorder.withBackend(
    RelayReplayBackend backend, {
    Object fps = 'auto',
    bool web = false,
    ReplayDelivery? delivery,
  }) : this._(backend, fps, web, delivery ?? sendReplay);

  RelayReplayRecorder._(this._backend, Object fps, this._web, this._delivery) {
    _ready = _call('create', {
      'fps': fps is int && fps >= 1 && fps <= 10 ? fps : null,
    }).then(_id);
  }

  final RelayReplayBackend _backend;
  final bool _web;
  final ReplayDelivery _delivery;
  late final Future<String> _ready;
  final _owners = <_Owner>{};
  final _entries = <_Entry>{};
  final _queue = <_Entry>[];
  final _clock = Stopwatch()..start();
  bool _destroyed = false, _running = false;
  Future<void>? _clearing, _destruction;
  String? _binding;
  _Entry? _preview;

  Future<Object?> _call(
    String method,
    Map<String, Object?> arguments, {
    Duration timeout = const Duration(seconds: 5),
  }) async {
    var abandoned = false;
    try {
      final work = _backend.invoke(method, arguments);
      unawaited(
        work.then((value) async {
          if (!abandoned || _id(value).isEmpty) return;
          final cleanup = switch (method) {
            'create' => ('destroy', 'recorderId'),
            'attach' => ('detach', 'attachmentId'),
            'freeze' || 'preview' => ('release', 'leaseId'),
            _ => null,
          };
          if (cleanup != null) await _call(cleanup.$1, {cleanup.$2: value});
        }, onError: (Object _) {}),
      );
      return await work.timeout(
        timeout,
        onTimeout: () {
          abandoned = true;
          return null;
        },
      );
    } catch (_) {
      return null;
    }
  }

  static String _id(Object? value) =>
      value is String && value.isNotEmpty && value.length <= 512 ? value : '';
  static Map<String, Object?> _omitted(String reason) => {'omitted': reason};
  bool _expired(_Entry entry) => _clock.elapsedMilliseconds >= entry.expiresAt;

  /// The selected capture target, not measured encoded FPS. Null means inactive.
  Future<int?> get currentFps async {
    if (_destroyed) return null;
    final id = await _ready;
    if (_destroyed || id.isEmpty) return null;
    final fps = await _call('getCurrentFPS', {'recorderId': id});
    return !_destroyed && fps is int && fps >= 1 && fps <= 10 ? fps : null;
  }

  @override
  Future<RelayReplayAttachment> attach(RelayReplayScope scope) async {
    if (_destroyed)
      throw StateError('Relay replay recorder has been destroyed.');
    final url = Uri.parse(scope.baseUrl);
    if (!['http', 'https'].contains(url.scheme) ||
        url.host.isEmpty ||
        url.userInfo.isNotEmpty ||
        url.hasFragment ||
        url.hasQuery) {
      throw ArgumentError('Invalid replay base URL.');
    }
    final normalized = url
        .replace(path: url.path.replaceFirst(RegExp(r'/+$'), ''))
        .toString()
        .replaceFirst(RegExp(r'/+$'), '');
    final key = jsonEncode([normalized, scope.teamId, scope.appId]);
    if (_binding != null && _binding != key)
      throw ArgumentError(
        'A recorder can only share one backend, team and app.',
      );
    _binding = key;
    final owner = _Owner(
      this,
      RelayReplayScope(
        baseUrl: normalized,
        teamId: scope.teamId,
        relayId: scope.relayId,
        publishableKey: scope.publishableKey,
        appId: scope.appId,
        enabled: scope.enabled,
      ),
    );
    final recorderId = await _ready;
    if (_destroyed) throw StateError('Relay replay attachment was cancelled.');
    owner.nativeId = recorderId.isEmpty
        ? ''
        : _id(
            await _call('attach', {
              'recorderId': recorderId,
              'baseUrl': normalized,
              'teamId': scope.teamId,
              'relayId': scope.relayId,
              'publishableKey': scope.publishableKey,
              'appId': scope.appId,
              'enabled': scope.enabled,
            }),
          );
    // Clearing history preserves attachments; wait until its old work is gone.
    final clearing = _clearing;
    if (clearing != null) await clearing;
    if (_destroyed) {
      if (owner.nativeId.isNotEmpty)
        await _call('detach', {'attachmentId': owner.nativeId});
      throw StateError('Relay replay attachment was cancelled.');
    }
    _owners.add(owner);
    return owner;
  }

  Future<RelayReplayLease> _freeze(
    _Owner owner,
    String id,
    DateTime invokedAt,
    bool retry,
    bool allowed,
  ) async {
    var existing = owner.entries[id];
    if (existing != null && (_expired(existing) || existing.cancelled)) {
      await _cancel(existing);
      existing = null;
    }
    if (existing != null) {
      if (!allowed || !owner.scope.enabled) {
        final stricter = existing.omitted != 'capture-disabled';
        existing.omitted = 'capture-disabled';
        existing.cancellation?.cancel();
        if (_web && stricter) {
          // The browser replaces the old lease with a media-free omission.
          existing.nativeId = _call('freeze', {
            'attachmentId': owner.nativeId,
            'submissionId': id,
            'isRetry': true,
            'allowed': false,
            'invokedAtEpochMs': existing.invokedAt.millisecondsSinceEpoch,
          }).then(_id);
          existing.released = null;
        } else if (!_web &&
            (!existing.running || existing.phase == 'materializing')) {
          await _releaseNative(existing);
        }
      }
      return existing;
    }
    if (_destroyed ||
        _clearing != null ||
        owner.detached ||
        _entries.length >= 4)
      return const _EmptyLease();
    final age = DateTime.now()
        .difference(invokedAt)
        .inMilliseconds
        .clamp(0, 60000);
    if (age >= 60000) return const _EmptyLease();
    final entry = _entry(
      owner,
      id,
      lifetime: Duration(milliseconds: 60000 - age),
      invokedAt: invokedAt,
    );
    if (_web ||
        allowed && owner.scope.enabled && !retry && owner.nativeId.isNotEmpty) {
      if (!allowed || !owner.scope.enabled) entry.omitted = 'capture-disabled';
      entry.nativeId = _call('freeze', {
        'attachmentId': owner.nativeId,
        'submissionId': id,
        'isRetry': retry,
        'allowed': allowed,
        'invokedAtEpochMs': invokedAt.millisecondsSinceEpoch,
      }).then(_id);
    } else {
      entry.omitted = !allowed || !owner.scope.enabled
          ? 'capture-disabled'
          : retry
          ? 'retry-no-history'
          : 'capture-unavailable';
    }
    return entry;
  }

  _Entry _entry(
    _Owner owner,
    String id, {
    bool preview = false,
    Duration lifetime = const Duration(seconds: 60),
    DateTime? invokedAt,
  }) {
    final entry = _Entry(
      this,
      owner,
      id,
      _clock.elapsedMilliseconds + lifetime.inMilliseconds,
      invokedAt ?? DateTime.now(),
      preview ? Completer<RelayReplayPreview>() : null,
    );
    _entries.add(entry);
    if (!preview) owner.entries[id] = entry;
    entry.timer = Timer(lifetime, () {
      unawaited(_cancel(entry));
    });
    return entry;
  }

  /// Export current history locally without creating a submission or an HTTP request.
  Future<RelayReplayPreview> preview() async {
    if (_destroyed)
      return RelayReplayPreview._(_omitted('destroyed'), () async {});
    if (_clearing != null || _preview != null || _entries.length >= 4)
      return RelayReplayPreview._(_omitted('resource-pressure'), () async {});
    _Owner? owner;
    for (final candidate in _owners) {
      if (!candidate.detached && candidate.scope.enabled) {
        owner = candidate;
        break;
      }
    }
    if (owner == null || owner.nativeId.isEmpty)
      return RelayReplayPreview._(_omitted('capture-unavailable'), () async {});
    final entry = _entry(owner, '', preview: true);
    _preview = entry;
    final selected = owner;
    entry.nativeId = _ready
        .then(
          (id) => entry.cancelled
              ? null
              : _call('preview', {
                  'attachmentId': selected.nativeId,
                  'recorderId': id,
                }),
        )
        .then(_id);
    _queue.add(entry);
    _pump();
    return entry.preview!.future;
  }

  Future<void> _accepted(_Entry entry, RelayReceipt receipt) async {
    if (entry.cancelled ||
        entry.queued ||
        receipt.submissionId != entry.id ||
        !_entries.contains(entry))
      return;
    if (_expired(entry)) {
      await _cancel(entry);
      return;
    }
    entry.queued = true;
    if (_web) {
      // The optional browser engine owns its own bounded upload worker.
      unawaited(() async {
        final id = await entry.nativeId;
        if (!entry.cancelled && id.isNotEmpty)
          await _call('accepted', {'leaseId': id, 'receipt': receipt.toJson()});
        _forget(entry);
      }());
    } else {
      _queue.add(entry);
      _pump();
    }
  }

  void _pump() {
    if (_running || _destroyed) return;
    while (_queue.isNotEmpty) {
      final entry = _queue.removeAt(0);
      if (entry.cancelled || !_entries.contains(entry)) continue;
      if (_expired(entry)) {
        unawaited(_cancel(entry));
        continue;
      }
      _running = true;
      entry.running = true;
      entry.work = Completer<void>();
      unawaited(_run(entry));
      return;
    }
  }

  Future<void> _run(_Entry entry) async {
    final cancellation = RelayCancellationToken();
    entry.cancellation = cancellation;
    final remaining = (entry.expiresAt - _clock.elapsedMilliseconds).clamp(
      0,
      30000,
    );
    final jobEnd = _clock.elapsedMilliseconds + remaining;
    final deadline = DateTime.now().add(Duration(milliseconds: remaining));
    final timeout = Timer(Duration(milliseconds: remaining), () {
      cancellation.cancel();
      if (entry.phase == 'materializing') unawaited(_releaseNative(entry));
    });
    try {
      if (entry.omitted != null) entry.video = _omitted(entry.omitted!);
      if (entry.video == null) {
        entry.phase = 'materializing';
        final id = await entry.nativeId;
        final available = (jobEnd - _clock.elapsedMilliseconds).clamp(0, 30000);
        final raw = id.isEmpty
            ? null
            : await _call('materialize', {
                'leaseId': id,
              }, timeout: Duration(milliseconds: available));
        entry.video = raw is Map
            ? Map<String, Object?>.from(raw)
            : _omitted(entry.omitted ?? 'capture-failed');
      }
      if (entry.omitted != null) entry.video = _omitted(entry.omitted!);
      if (entry.cancelled ||
          cancellation.isCancelled ||
          _expired(entry) ||
          _clock.elapsedMilliseconds >= jobEnd)
        throw StateError('Replay cancelled.');
      final video = validateVideo(entry.video!, web: _web);
      if (entry.preview != null) {
        if (!entry.preview!.isCompleted)
          entry.preview!.complete(
            RelayReplayPreview._(video, () => _cancel(entry)),
          );
        if (video.containsKey('omitted')) await _dispose(entry);
      } else {
        entry.phase = 'uploading';
        await _delivery(
          entry.owner.scope,
          entry.id,
          video,
          cancellation,
          deadline,
        );
        await _dispose(entry);
      }
    } catch (_) {
      if (entry.preview != null) {
        if (!entry.preview!.isCompleted)
          entry.preview!.complete(
            RelayReplayPreview._(_omitted('capture-failed'), () async {}),
          );
        await _dispose(entry);
      }
      // Keep failed event media for a deliberate retry within the original lease.
    } finally {
      timeout.cancel();
      entry.running = false;
      entry.phase = null;
      entry.cancellation = null;
      entry.queued = false;
      if (entry.omitted == 'capture-disabled') await _releaseNative(entry);
      if (entry.cancelled) await _dispose(entry);
      entry.work?.complete();
      entry.work = null;
      _running = false;
      _pump();
    }
  }

  void _forget(_Entry entry) {
    _entries.remove(entry);
    entry.timer?.cancel();
    if (entry.owner.entries[entry.id] == entry)
      entry.owner.entries.remove(entry.id);
    if (_preview == entry) _preview = null;
  }

  Future<void> _releaseNative(_Entry entry) => entry.released ??= () async {
    final id = await entry.nativeId;
    if (id.isNotEmpty) await _call('release', {'leaseId': id});
    entry.video = null;
  }();

  Future<void> _dispose(_Entry entry) async {
    _forget(entry);
    await _releaseNative(entry);
  }

  Future<void> _cancel(_Entry entry) async {
    if (!entry.cancelled) {
      entry.cancelled = true;
      entry.cancellation?.cancel();
      entry.timer?.cancel();
      if (entry.preview != null && !entry.preview!.isCompleted)
        entry.preview!.complete(
          RelayReplayPreview._(_omitted('cancelled'), () async {}),
        );
    }
    if (entry.phase == 'materializing') await _releaseNative(entry);
    if (entry.running) await entry.work?.future;
    await _dispose(entry);
  }

  Future<void> _detach(_Owner owner) async {
    return owner.detaching ??= () async {
      owner.detached = true;
      await Future.wait(
        _entries.where((entry) => entry.owner == owner).toList().map(_cancel),
      );
      _owners.remove(owner);
      if (owner.nativeId.isNotEmpty)
        await _call('detach', {'attachmentId': owner.nativeId});
    }();
  }

  /// Discard history and cancel pending media work before releasing its files.
  Future<void> clear() => _clearing ??= () async {
    try {
      await Future.wait(_entries.toList().map(_cancel));
      _queue.clear();
      final id = await _ready;
      if (id.isNotEmpty) await _call('clear', {'recorderId': id});
    } finally {
      _clearing = null;
    }
  }();

  /// Permanently stop recording. Destroying a client alone leaves peers recording.
  Future<void> destroy() => _destruction ??= () async {
    _destroyed = true;
    await clear();
    await Future.wait(_owners.toList().map(_detach));
    final id = await _ready;
    if (id.isNotEmpty) await _call('destroy', {'recorderId': id});
  }();
}

final class _Owner implements RelayReplayAttachment {
  _Owner(this.recorder, this.scope);
  final RelayReplayRecorder recorder;
  final RelayReplayScope scope;
  final entries = <String, _Entry>{};
  String nativeId = '';
  bool detached = false;
  Future<void>? detaching;
  @override
  Future<RelayReplayLease> freeze(
    String submissionId, {
    required DateTime invokedAt,
    required bool isRetry,
    required bool allowed,
  }) => recorder._freeze(this, submissionId, invokedAt, isRetry, allowed);
  @override
  Future<void> detach() => recorder._detach(this);
}

final class _Entry implements RelayReplayLease {
  _Entry(
    this.recorder,
    this.owner,
    this.id,
    this.expiresAt,
    this.invokedAt,
    this.preview,
  );
  final RelayReplayRecorder recorder;
  final _Owner owner;
  final String id;
  final int expiresAt;
  final DateTime invokedAt;
  final Completer<RelayReplayPreview>? preview;
  Future<String> nativeId = Future.value('');
  Future<void>? released;
  Timer? timer;
  Completer<void>? work;
  RelayCancellationToken? cancellation;
  Map<String, Object?>? video;
  String? omitted, phase;
  bool cancelled = false, queued = false, running = false;
  @override
  Future<void> accepted(RelayReceipt receipt) =>
      recorder._accepted(this, receipt);
  @override
  Future<void> cancel() => recorder._cancel(this);
}

final class _EmptyLease implements RelayReplayLease {
  const _EmptyLease();
  @override
  Future<void> accepted(RelayReceipt receipt) async {}
  @override
  Future<void> cancel() async {}
}
