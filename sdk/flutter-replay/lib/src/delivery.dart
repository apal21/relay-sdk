import 'package:feedbackrelay/feedbackrelay.dart';
import 'package:feedbackrelay/replay_support.dart';

Map<String, Object?> validateVideo(
  Map<String, Object?> value, {
  bool web = false,
}) {
  final omitted = value['omitted'];
  if (omitted is String && omitted.isNotEmpty) {
    return {
      'omitted': RegExp(r'^[\x20-\x7e]{1,64}$').hasMatch(omitted)
          ? omitted
          : 'capture-failed',
    };
  }
  final uri = value['uri'];
  final parsed = uri is String ? Uri.tryParse(uri) : null;
  bool bounded(String key, int maximum, {bool positive = false}) {
    final number = value[key];
    return number is int && number >= (positive ? 1 : 0) && number <= maximum;
  }

  if (parsed == null ||
      parsed.scheme != (web ? 'blob' : 'file') ||
      parsed.hasQuery ||
      parsed.hasFragment ||
      parsed.userInfo.isNotEmpty ||
      !bounded('byteSize', 2 * 1024 * 1024, positive: true) ||
      !bounded('width', 720, positive: true) ||
      !bounded('height', 720, positive: true) ||
      (value['width'] as int).isOdd ||
      (value['height'] as int).isOdd ||
      !bounded('durationMs', 10000, positive: true) ||
      !bounded('startedBeforeEventMs', 10000) ||
      !bounded('endedBeforeEventMs', 10000)) {
    throw const FormatException('Invalid replay video.');
  }
  final start = value['startedBeforeEventMs'] as int,
      end = value['endedBeforeEventMs'] as int;
  if (end > start || ((value['durationMs'] as int) - start + end).abs() > 1) {
    throw const FormatException('Invalid replay timestamps.');
  }
  return value;
}

Future<void> sendReplay(
  RelayReplayScope scope,
  String submissionId,
  Map<String, Object?> value,
  RelayCancellationToken cancellation,
  DateTime deadline,
) async {
  final video = validateVideo(value);
  final transport = RelayTransport(scope);
  try {
    final description = video.containsKey('omitted')
        ? {'omitted': video['omitted']}
        : {
            'video': {
              'mimeType': 'video/mp4',
              for (final field in [
                'byteSize',
                'width',
                'height',
                'durationMs',
                'startedBeforeEventMs',
                'endedBeforeEventMs',
              ])
                field: video[field],
            },
          };
    final result = await transport.post(
      '/replays',
      {'protocolVersion': 1, 'submissionId': submissionId, ...description},
      cancellation: cancellation,
      deadline: deadline,
    );
    final id = result['id'];
    if (id is! String ||
        id.isEmpty ||
        id.length > 512 ||
        id == '.' ||
        id == '..' ||
        ![
          'pending',
          'ready',
          'omitted',
          'failed',
          'expired',
        ].contains(result['status'])) {
      throw const FormatException('Invalid replay receipt.');
    }
    if (result['status'] != 'pending') return;
    final upload = result['upload'];
    if (video.containsKey('omitted') ||
        upload is! Map ||
        upload['url'] is! String ||
        upload['fields'] is! Map) {
      throw const FormatException('Invalid replay ticket.');
    }
    final fields = <String, String>{};
    for (final entry in (upload['fields'] as Map).entries) {
      if (entry.key is! String || entry.value is! String)
        throw const FormatException('Invalid replay upload fields.');
      fields[entry.key as String] = entry.value as String;
    }
    await transport.uploadMultipart(
      url: upload['url'] as String,
      fields: fields,
      file: RelayFile.uri(
        Uri.parse(video['uri'] as String),
        filename: '$submissionId.mp4',
        mimeType: 'video/mp4',
      ),
      byteSize: video['byteSize'] as int,
      cancellation: cancellation,
      deadline: deadline,
    );
    final completed = await transport.post(
      '/replays/${Uri.encodeComponent(id)}/complete',
      {},
      cancellation: cancellation,
      deadline: deadline,
    );
    if (completed['id'] != id || completed['status'] != 'ready')
      throw const FormatException('Invalid replay completion.');
  } finally {
    transport.close();
  }
}
