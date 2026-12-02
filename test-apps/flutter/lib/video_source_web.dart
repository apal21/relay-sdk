import 'package:video_player/video_player.dart';

VideoPlayerController openLocalVideo(Uri uri) =>
    VideoPlayerController.networkUrl(uri);
