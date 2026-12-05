import 'dart:async';
import 'dart:convert';

import 'package:feedbackrelay/feedbackrelay.dart';
import 'package:feedbackrelay_replay/feedbackrelay_replay.dart';
import 'package:flutter/foundation.dart'
    show kIsWeb, defaultTargetPlatform, TargetPlatform;
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:video_player/video_player.dart';

import 'video_source.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(RelayDemoRoot(controller: RelayDemoController()));
}

enum DemoSample {
  json('Nested JSON'),
  text('String'),
  error('Error with stack'),
  cycle('Circular object'),
  multipart('Multipart fields and file');

  const DemoSample(this.label);
  final String label;
}

class _Retry {
  _Retry(this.data, this.stackTrace, this.id, this.context, this.screenshot);
  final Object? data;
  final StackTrace? stackTrace;
  final String id;
  final Map<String, Object?> context;
  final bool screenshot;
}

class _LocalPreview {
  _LocalPreview(this.clip);
  final RelayReplayPreview clip;
  VideoPlayerController? video;
  bool ready = false, closed = false;
  final _stopped = Completer<void>();
  Future<void>? _closing;

  Future<bool> setup(Future<void> Function() action) async {
    if (closed) return false;
    await Future.any([action(), _stopped.future]);
    return !closed;
  }

  Future<void> close() => _closing ??= () async {
    closed = true;
    _stopped.complete();
    try {
      await video?.dispose();
    } catch (_) {
      // A failed player teardown must not prevent releasing the SDK lease.
    } finally {
      await clip.release();
    }
  }();
}

/// Application-owned state. No UI, player or fixture code is part of the SDK.
class RelayDemoController extends ChangeNotifier with WidgetsBindingObserver {
  final captureSource = RelayCaptureSource();
  RelayClient? _client;
  RelayReplayRecorder? _recorder;
  RelayCancellationToken? _cancellation;
  _Retry? _retry;
  Map<String, Object?> _context = {
    'source': 'flutter-test-app',
    'userId': 'synthetic-demo-user',
  };
  final records = <String>[];
  String baseUrl = 'http://127.0.0.1:8787',
      teamId = 'local-team',
      relayId = 'contact',
      publishableKey = 'pk_local_test';
  String status = 'Starting…',
      result = 'No receipt yet.',
      battery = 'Unavailable';
  String screenshotStatus = 'No screenshot yet.',
      previewStatus = 'Replay is off.';
  bool ready = false,
      pending = false,
      connecting = false,
      replayEnabled = false,
      captureAllowed = true;
  bool skipCapture = false, replaceContext = false, previewBusy = false;
  bool secureWindow = false;
  bool get canProtectWindow =>
      !kIsWeb && defaultTargetPlatform == TargetPlatform.android;
  DemoSample sample = DemoSample.json;
  Object fps = 'auto';
  int? currentFps;
  int counter = 0, _clientGeneration = 0, _previewGeneration = 0;
  Uint8List? screenshot;
  _LocalPreview? _localPreview;
  RelayReplayPreview? get preview =>
      _localPreview?.ready == true ? _localPreview?.clip : null;
  VideoPlayerController? get player =>
      _localPreview?.ready == true ? _localPreview?.video : null;
  Timer? _clock, _previewExpiry;
  Future<void>? _shutdown;
  Future<void> _previewCleanup = Future.value();
  bool _closed = false, _foreground = true, _samplingFps = false;
  bool get canRetry => _retry != null && ready && !pending;

  Future<void> initialize() async {
    WidgetsBinding.instance.addObserver(this);
    _clock = Timer.periodic(const Duration(seconds: 1), (_) async {
      if (!_foreground || _closed) return;
      counter++;
      if (!_samplingFps) {
        _samplingFps = true;
        final recorder = _recorder;
        try {
          final value = await recorder?.currentFps;
          if (identical(recorder, _recorder)) currentFps = value;
        } catch (_) {
          currentFps = null;
        } finally {
          _samplingFps = false;
        }
      }
      _changed();
    });
    await connect();
  }

  Future<void> connect({
    String? url,
    String? team,
    String? relay,
    String? key,
    bool? record,
    bool? allowCapture,
    Object? rate,
  }) async {
    if (connecting || _closed) return;
    connecting = true;
    final generation = ++_clientGeneration;
    ready = false;
    pending = false;
    _cancellation?.cancel();
    _cancellation = null;
    _retry = null;
    await clearPreview();
    _client?.destroy();
    _client = null;
    final old = _recorder;
    _recorder = null;
    currentFps = null;
    await old?.destroy();
    if (_closed || generation != _clientGeneration) {
      connecting = false;
      _changed();
      return;
    }
    screenshot = null;
    records.clear();
    result = 'No receipt yet.';
    battery = 'Unavailable';
    try {
      baseUrl = (url ?? baseUrl).trim();
      teamId = (team ?? teamId).trim();
      relayId = (relay ?? relayId).trim();
      publishableKey = (key ?? publishableKey).trim();
      replayEnabled = record ?? replayEnabled;
      captureAllowed = allowCapture ?? captureAllowed;
      fps = rate ?? fps;
      _recorder = replayEnabled
          ? RelayReplayRecorder(fps: fps, captureSource: captureSource)
          : null;
      _client = RelayClient(
        teamId: teamId,
        relayId: relayId,
        publishableKey: publishableKey,
        baseUrl: baseUrl,
        context: _context,
        screenshot: captureAllowed,
        replay: _recorder,
        captureSource: captureSource,
      );
      if (_closed || generation != _clientGeneration) {
        _client?.destroy();
        return;
      }
      ready = true;
      status = 'Ready for relay $relayId.';
      screenshotStatus = replayEnabled
          ? 'Replay replaces PNG capture.'
          : 'No screenshot yet.';
      previewStatus = replayEnabled
          ? 'Recording locally. Preview does not send anything.'
          : 'Replay is off.';
    } catch (error) {
      _client?.destroy();
      _client = null;
      await _recorder?.destroy();
      _recorder = null;
      status = 'Configuration failed: $error';
    }
    connecting = false;
    _changed();
  }

  (Object?, StackTrace?) _input() {
    switch (sample) {
      case DemoSample.text:
        return ('Synthetic Flutter feedback', null);
      case DemoSample.error:
        try {
          throw StateError('Synthetic checkout failure');
        } catch (error, stack) {
          return (error, stack);
        }
      case DemoSample.cycle:
        final value = <String, Object?>{
          'screen': 'checkout',
          'password': 'synthetic-secret',
        };
        value['self'] = value;
        return (value, null);
      case DemoSample.multipart:
        final form = RelayFormData()
          ..append('message', 'Synthetic Flutter feedback')
          ..append('tag', 'flutter')
          ..append('tag', 'synthetic')
          ..appendFile(
            'attachment',
            RelayFile.bytes(
              Uint8List.fromList(utf8.encode('Relay\n')),
              filename: 'sample.txt',
              mimeType: 'text/plain',
            ),
          );
        return (form, null);
      case DemoSample.json:
        return (
          {
            'screen': 'checkout',
            'count': 0,
            'enabled': false,
            'empty': null,
            'items': [
              0,
              false,
              null,
              'sample',
              {'amount': 12.5},
            ],
            'customer': {'name': 'Synthetic demo', 'returning': false},
          },
          null,
        );
    }
  }

  Future<void> submit({bool retry = false}) async {
    final client = _client;
    if (client == null || !ready || pending) return;
    final saved = retry ? _retry : null;
    if (retry && saved == null) return;
    final (data, stack) = saved == null
        ? _input()
        : (saved.data, saved.stackTrace);
    final context =
        saved?.context ??
        (replaceContext
            ? <String, Object?>{
                'source': 'flutter-test-app',
                'scope': 'one-send',
              }
            : Map<String, Object?>.from(_context));
    final allowed = !skipCapture && (saved?.screenshot ?? true);
    final generation = _clientGeneration;
    final cancellation = RelayCancellationToken();
    _cancellation = cancellation;
    pending = true;
    _retry = null;
    screenshot = null;
    screenshotStatus = replayEnabled
        ? 'Replay replaces PNG capture.'
        : captureAllowed && allowed
        ? 'Waiting for screenshot…'
        : 'Capture disabled for this send.';
    if (replayEnabled && captureAllowed && allowed) {
      if (!retry) unawaited(previewRecording());
    } else {
      await clearPreview();
    }
    status = 'Sending to $relayId…';
    _changed();
    try {
      final receipt = await client.send(
        data,
        submissionId: saved?.id,
        context: context,
        screenshot: allowed,
        stackTrace: stack,
        cancellation: cancellation,
        onCollected: (collected) {
          if (_closed || generation != _clientGeneration) return;
          records.insert(0, collected.json);
          if (records.length > 5) records.removeLast();
          screenshot = collected.screenshot;
          screenshotStatus = screenshot != null
              ? 'Actual locally collected PNG.'
              : replayEnabled
              ? 'Replay replaces PNG capture.'
              : 'Screenshot unavailable or disabled.';
          try {
            final value = jsonDecode(collected.json) as Map<String, dynamic>;
            final level =
                (value['submission']
                    as Map<String, dynamic>)['device']?['batteryLevel'];
            battery = level is num && level.isFinite && level >= 0 && level <= 1
                ? '${(level * 100).round()}%'
                : 'Unavailable';
          } catch (_) {
            battery = 'Unavailable';
          }
          _changed();
        },
      );
      if (_closed || generation != _clientGeneration) return;
      result = const JsonEncoder.withIndent('  ').convert(receipt.toJson());
      status = 'Accepted: ${receipt.submissionId}';
    } on RelaySendException catch (error) {
      if (_closed || generation != _clientGeneration) return;
      result = 'Submission ID: ${error.submissionId}';
      status = 'Error [${error.code}]: ${error.message}';
      final id = error.submissionId;
      if (id != null &&
          ![
            'invalid-data',
            'invalid-options',
            'destroyed',
            'busy',
          ].contains(error.code))
        _retry = _Retry(data, stack, id, context, allowed);
    } catch (error) {
      if (!_closed && generation == _clientGeneration)
        status = 'Could not send: $error';
    } finally {
      if (generation == _clientGeneration) {
        pending = false;
        _cancellation = null;
        _changed();
      }
    }
  }

  void cancel() => _cancellation?.cancel();
  Future<void> setSecure(bool enabled) async {
    if (!canProtectWindow) return;
    await const MethodChannel('feedbackrelay_test/host')
        .invokeMethod<void>('setSecure', {'enabled': enabled});
    secureWindow = enabled;
    _changed();
  }

  void contextAction(String action) {
    try {
      final client = _client;
      if (client == null)
        throw StateError('Apply connection to create a client first.');
      if (action == 'invalid') {
        client.setContext({'invalid': double.nan});
        status = 'Unexpected context acceptance.';
      } else if (action == 'clear') {
        client.clearContext();
        _context = {};
        status = 'Context cleared.';
      } else {
        final value = <String, Object?>{
          'source': 'flutter-test-app',
          'userId': 'synthetic-demo-user',
        };
        client.setContext(value);
        _context = value;
        status = 'Context replaced.';
      }
    } catch (error) {
      status = action == 'invalid'
          ? 'Invalid context rejected.'
          : 'Context unavailable: $error';
    }
    _changed();
  }

  Future<void> destroyClient() async {
    _clientGeneration++;
    ready = false;
    pending = false;
    _cancellation?.cancel();
    _cancellation = null;
    _retry = null;
    screenshot = null;
    await clearPreview();
    _client?.destroy();
    _client = null;
    status = 'Client destroyed. Apply connection to create another.';
    _changed();
  }

  Future<void> previewRecording() async {
    await clearPreview();
    final recorder = _recorder, generation = _previewGeneration;
    if (recorder == null || _closed) return;
    previewBusy = true;
    previewStatus = 'Preparing a local video. No submission is made.';
    _changed();
    // The borrowed SDK URI expires. Stop its player before releasing the lease.
    _previewExpiry = Timer(const Duration(seconds: 45), () {
      unawaited(clearPreview());
    });
    _LocalPreview? owned;
    try {
      final clip = await recorder.preview();
      if (_closed ||
          generation != _previewGeneration ||
          !identical(recorder, _recorder)) {
        await clip.release();
        return;
      }
      final uri = clip.uri;
      if (uri == null) {
        previewStatus = 'Video unavailable: ${clip.omitted ?? 'no-history'}';
        await clip.release();
        return;
      }
      final candidate = _LocalPreview(clip);
      owned = candidate;
      _localPreview = candidate;
      final video = openLocalVideo(uri);
      candidate.video = video;
      if (!await candidate.setup(video.initialize)) return;
      final value = video.value;
      if (!value.size.isFinite ||
          value.size.isEmpty ||
          value.duration <= Duration.zero) {
        previewStatus = 'Video unavailable: player metadata is not ready. Try preview again.';
        return;
      }
      if (!await candidate.setup(() => video.setLooping(true)) ||
          !await candidate.setup(() => video.setVolume(0)) ||
          !await candidate.setup(video.play) ||
          _closed ||
          generation != _previewGeneration ||
          !identical(recorder, _recorder))
        return;
      candidate.ready = true;
      previewStatus =
          '${clip.width} × ${clip.height} · ${clip.durationMs} ms · ${clip.byteSize} bytes · local only';
    } catch (error) {
      if (generation == _previewGeneration)
        previewStatus = 'Preview failed: $error';
    } finally {
      if (owned != null && !owned.ready) {
        if (identical(_localPreview, owned)) _localPreview = null;
        await _releasePreview(owned);
      }
      if (generation == _previewGeneration) {
        previewBusy = false;
        _changed();
      }
    }
  }

  Future<void> clearPreview() async {
    _previewGeneration++;
    _previewExpiry?.cancel();
    _previewExpiry = null;
    final owned = _localPreview;
    _localPreview = null;
    previewBusy = false;
    previewStatus = 'Local preview cleared.';
    _changed();
    await _releasePreview(owned);
  }

  Future<void> _releasePreview(_LocalPreview? owned) {
    final previous = _previewCleanup, closing = owned?.close();
    return _previewCleanup = () async {
      // A later clear still waits for readers detached by an earlier clear.
      try {
        await previous;
      } catch (_) {}
      await closing;
    }();
  }

  Future<void> clearReplay() async {
    await clearPreview();
    await _recorder?.clear();
    status = 'Replay history cleared.';
    _changed();
  }

  Future<void> destroyRecorder() async {
    await clearPreview();
    await _recorder?.destroy();
    currentFps = null;
    status = 'Recorder destroyed. Data still sends.';
    _changed();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (!_foreground) {
      currentFps = null;
      unawaited(clearPreview());
    }
  }

  void _changed() {
    if (!_closed) notifyListeners();
  }

  void update() => _changed();
  Future<void> shutdown() => _shutdown ??= _close();
  Future<void> _close() async {
    _closed = true;
    _clientGeneration++;
    _clock?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    if (secureWindow) {
      try {
        await setSecure(false);
      } catch (_) {}
    }
    _cancellation?.cancel();
    await clearPreview();
    _client?.destroy();
    await _recorder?.destroy();
    captureSource.destroy();
    super.dispose();
  }
}

class RelayDemoRoot extends StatefulWidget {
  const RelayDemoRoot({super.key, required this.controller});
  final RelayDemoController controller;
  @override
  State<RelayDemoRoot> createState() => _RelayDemoRootState();
}

class _RelayDemoRootState extends State<RelayDemoRoot> {
  late final url = TextEditingController(text: widget.controller.baseUrl);
  late final team = TextEditingController(text: widget.controller.teamId);
  late final relay = TextEditingController(text: widget.controller.relayId);
  late final keyValue = TextEditingController(
    text: widget.controller.publishableKey,
  );
  final fps = TextEditingController(text: 'auto');
  bool replay = false, capture = true;
  RelayDemoController get demo => widget.controller;
  @override
  void initState() {
    super.initState();
    unawaited(demo.initialize());
  }

  @override
  void dispose() {
    for (final edit in [url, team, relay, keyValue, fps]) {
      edit.dispose();
    }
    unawaited(demo.shutdown());
    super.dispose();
  }

  Widget field(String id, String label, TextEditingController edit) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: TextField(
      key: ValueKey(id),
      controller: edit,
      decoration: InputDecoration(
        labelText: label,
        border: const OutlineInputBorder(),
      ),
      autocorrect: false,
    ),
  );
  Widget button(String id, String label, FutureOr<void> Function()? action) =>
      Padding(
        padding: const EdgeInsets.symmetric(vertical: 3),
        child: OutlinedButton(
          key: ValueKey(id),
          onPressed: action == null
              ? null
              : () async {
                  try {
                    await action();
                  } catch (error) {
                    demo.status = 'Action failed: $error';
                    demo.update();
                  }
                },
          child: Text(label),
        ),
      );
  Widget toggle(
    String id,
    String label,
    bool value,
    ValueChanged<bool> changed,
  ) => SwitchListTile(
    key: ValueKey(id),
    title: Text(label),
    value: value,
    onChanged: changed,
    contentPadding: EdgeInsets.zero,
  );
  @override
  Widget build(BuildContext context) => RelayCaptureBoundary(
    source: demo.captureSource,
    child: MaterialApp(
      title: 'Relay Flutter test',
      theme: ThemeData(useMaterial3: true),
      home: AnimatedBuilder(
        animation: demo,
        builder: (context, _) => Scaffold(
          appBar: AppBar(
            title: const Text('Relay · Flutter'),
            bottom: PreferredSize(
              preferredSize: const Size.fromHeight(48),
              child: ColoredBox(
                color: const Color(0xff2563eb),
                child: SizedBox(
                  width: double.infinity,
                  height: 48,
                  child: Center(
                    child: Text(
                      'Flutter capture marker · ${demo.counter}',
                      key: const ValueKey('test.marker'),
                      style: const TextStyle(color: Colors.white),
                    ),
                  ),
                ),
              ),
            ),
          ),
          body: SingleChildScrollView(
            key: const ValueKey('test.scroll'),
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Text(
                  'Developer-owned controls. The SDK displays no UI. Use synthetic data.',
                ),
                Text(demo.status, key: const ValueKey('test.status')),
                Text(
                  'Battery from latest collected diagnostics: ${demo.battery}',
                  key: const ValueKey('test.battery'),
                ),
                field('test.url', 'Test server URL', url),
                field('test.team', 'Team ID', team),
                field('test.relay', 'Relay ID', relay),
                field('test.key', 'Publishable key', keyValue),
                toggle(
                  'test.allowCapture',
                  'Allow screenshot or replay for this client',
                  capture,
                  (value) => setState(() {
                    capture = value;
                  }),
                ),
                toggle(
                  'test.replay',
                  'Record local replay',
                  replay,
                  (value) => setState(() {
                    replay = value;
                  }),
                ),
                field('test.fps', 'Replay FPS: auto or 1–10', fps),
                Text(
                  '${demo.fps == 'auto' ? 'Auto' : 'Fixed'} · ${demo.currentFps == null ? 'Unavailable' : '${demo.currentFps} FPS'}',
                  key: const ValueKey('test.currentFps'),
                ),
                button(
                  'test.connect',
                  'Apply connection',
                  demo.connecting
                      ? null
                      : () async {
                          final text = fps.text.trim();
                          final rate = text == 'auto'
                              ? 'auto'
                              : int.tryParse(text);
                          if (rate == null ||
                              rate is int && (rate < 1 || rate > 10)) {
                            demo.status =
                                'Use auto or a whole FPS from 1 to 10.';
                            demo.update();
                            return;
                          }
                          await demo.connect(
                            url: url.text,
                            team: team.text,
                            relay: relay.text,
                            key: keyValue.text,
                            record: replay,
                            allowCapture: capture,
                            rate: rate,
                          );
                        },
                ),
                const Text(
                  'Apply after changing connection or recording settings. Relay IDs: contact, diagnostic, fail-once, wait, upload-fail, replay-upload-fail, replay-complete-fail.',
                ),
                DropdownButtonFormField<DemoSample>(
                  key: const ValueKey('test.sample'),
                  initialValue: demo.sample,
                  decoration: const InputDecoration(labelText: 'Data example'),
                  items: DemoSample.values
                      .map(
                        (sample) => DropdownMenuItem(
                          value: sample,
                          child: Text(sample.label),
                        ),
                      )
                      .toList(),
                  onChanged: (value) {
                    if (value != null) {
                      demo.sample = value;
                      demo.update();
                    }
                  },
                ),
                toggle(
                  'test.skipCapture',
                  'Skip screenshot or replay for this send',
                  demo.skipCapture,
                  (value) {
                    demo.skipCapture = value;
                    demo.update();
                  },
                ),
                toggle(
                  'test.replaceContext',
                  'Replace context for this send',
                  demo.replaceContext,
                  (value) {
                    demo.replaceContext = value;
                    demo.update();
                  },
                ),
                if (demo.canProtectWindow)
                  toggle(
                    'test.secure',
                    'Secure Android window',
                    demo.secureWindow,
                    (value) async {
                      try {
                        await demo.setSecure(value);
                      } catch (error) {
                        demo.status =
                            'Could not change window protection: $error';
                        demo.update();
                      }
                    },
                  ),
                button(
                  'test.send',
                  'Send data',
                  demo.ready && !demo.pending ? () => demo.submit() : null,
                ),
                button(
                  'test.retry',
                  'Retry same submission',
                  demo.canRetry ? () => demo.submit(retry: true) : null,
                ),
                button(
                  'test.cancel',
                  'Cancel pending send',
                  demo.pending ? demo.cancel : null,
                ),
                button(
                  'test.context',
                  'Set demo context',
                  () => demo.contextAction('set'),
                ),
                button(
                  'test.clearContext',
                  'Clear context',
                  () => demo.contextAction('clear'),
                ),
                button(
                  'test.invalidContext',
                  'Reject invalid context',
                  () => demo.contextAction('invalid'),
                ),
                button('test.destroy', 'Destroy client', demo.destroyClient),
                button(
                  'test.preview',
                  'Preview recording without sending',
                  demo.replayEnabled && !demo.previewBusy
                      ? demo.previewRecording
                      : null,
                ),
                button(
                  'test.clearPreview',
                  'Clear local video',
                  demo.clearPreview,
                ),
                button(
                  'test.clearReplay',
                  'Clear replay history',
                  demo.clearReplay,
                ),
                button(
                  'test.destroyReplay',
                  'Destroy replay recorder',
                  demo.destroyRecorder,
                ),
                Text(
                  demo.previewStatus,
                  key: const ValueKey('test.previewStatus'),
                ),
                if (demo.player case final video?) ...[
                  AspectRatio(
                    aspectRatio: video.value.aspectRatio,
                    child: VideoPlayer(
                      video,
                      key: const ValueKey('test.video'),
                    ),
                  ),
                  button(
                    'test.playPause',
                    'Play / pause local video',
                    () async {
                      if (video.value.isPlaying) {
                        await video.pause();
                      } else {
                        await video.play();
                      }
                    },
                  ),
                ],
                Text(
                  demo.screenshotStatus,
                  key: const ValueKey('test.screenshotStatus'),
                ),
                if (demo.screenshot case final bytes?)
                  Image.memory(
                    bytes,
                    key: const ValueKey('test.screenshot'),
                    height: 220,
                    fit: BoxFit.contain,
                    semanticLabel: 'Actual collected screenshot',
                  ),
                const Text(
                  'Collected locally before upload. These records do not come back from the server. Media remains visible after delivery fails.',
                ),
                SelectableText(
                  demo.records.isEmpty
                      ? 'No collected records yet.'
                      : demo.records.join('\n\n'),
                  key: const ValueKey('test.collected'),
                  style: const TextStyle(fontFamily: 'monospace', fontSize: 12),
                ),
                const Text('Delivery receipt'),
                SelectableText(
                  demo.result,
                  key: const ValueKey('test.receipt'),
                ),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}
