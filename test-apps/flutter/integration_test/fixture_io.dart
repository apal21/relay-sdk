import 'dart:convert';
import 'dart:io';

Future<Map<String, dynamic>> readFixture() async {
  final client = HttpClient()..connectionTimeout = const Duration(seconds: 3);
  try {
    final request = await client.getUrl(
      Uri.parse('http://127.0.0.1:8787/_test/submissions'),
    );
    final response = await request.close().timeout(const Duration(seconds: 3));
    if (response.statusCode != 200)
      throw HttpException('Test server returned ${response.statusCode}.');
    final bytes = <int>[];
    await for (final chunk in response.timeout(const Duration(seconds: 3))) {
      if (bytes.length + chunk.length > 1024 * 1024)
        throw const FormatException('Fixture response exceeds 1 MiB.');
      bytes.addAll(chunk);
    }
    return jsonDecode(utf8.decode(bytes)) as Map<String, dynamic>;
  } finally {
    client.close(force: true);
  }
}

Future<bool> localUriExists(Uri uri) => File.fromUri(uri).exists();
