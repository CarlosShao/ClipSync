import 'dart:ui' show Color;
import 'package:flutter/material.dart' show HSLColor;

// 纯函数颜色解析与 HEX / RGB / HSL 格式互转（无 UI / 状态依赖，便于单测）。

final RegExp _hexPattern = RegExp(r'^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$');
final RegExp _rgbPattern = RegExp(
  r'^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$',
  caseSensitive: false,
);
final RegExp _hslPattern = RegExp(
  r'^hsl\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)%\s*,\s*(\d+(?:\.\d+)?)%\s*\)$',
  caseSensitive: false,
);

/// 解析 `#RGB` / `#RRGGBB` / `rgb(r, g, b)` / `hsl(h, s%, l%)` 整串文本；
/// 非法格式、分量越界返回 null。
Color? tryParseCssColor(String input) {
  final String text = input.trim();
  final hexMatch = _hexPattern.firstMatch(text);
  if (hexMatch != null) {
    String hex = hexMatch.group(1)!;
    if (hex.length == 3) {
      hex = hex.split('').map((c) => '$c$c').join();
    }
    final int? rgb = int.tryParse(hex, radix: 16);
    if (rgb == null) return null;
    return Color(0xFF000000 | rgb);
  }

  final rgbMatch = _rgbPattern.firstMatch(text);
  if (rgbMatch != null) {
    final int r = int.parse(rgbMatch.group(1)!);
    final int g = int.parse(rgbMatch.group(2)!);
    final int b = int.parse(rgbMatch.group(3)!);
    if (r > 255 || g > 255 || b > 255) return null;
    return Color.fromARGB(255, r, g, b);
  }

  final hslMatch = _hslPattern.firstMatch(text);
  if (hslMatch != null) {
    final double h = double.parse(hslMatch.group(1)!);
    final double s = double.parse(hslMatch.group(2)!);
    final double l = double.parse(hslMatch.group(3)!);
    if (s > 100 || l > 100) return null;
    final double normalizedHue = ((h % 360) + 360) % 360;
    return HSLColor.fromAHSL(1.0, normalizedHue, s / 100.0, l / 100.0).toColor();
  }
  return null;
}

bool isColorText(String input) => tryParseCssColor(input) != null;

String formatColorHex(Color color) {
  final int value = color.toARGB32() & 0xFFFFFF;
  return '#${value.toRadixString(16).padLeft(6, '0').toUpperCase()}';
}

String formatColorRgb(Color color) {
  final argb = color.toARGB32();
  final int r = (argb >> 16) & 0xFF;
  final int g = (argb >> 8) & 0xFF;
  final int b = argb & 0xFF;
  return 'rgb($r, $g, $b)';
}

String formatColorHsl(Color color) {
  final hsl = HSLColor.fromColor(color);
  final int h = hsl.hue.round() % 360;
  final int s = (hsl.saturation * 100).round().clamp(0, 100);
  final int l = (hsl.lightness * 100).round().clamp(0, 100);
  return 'hsl($h, $s%, $l%)';
}

/// 按亮度自动选择色票上的前景文字色（浅底深字 / 深底白字）。
Color colorSwatchForeground(Color background) =>
    background.computeLuminance() > 0.45
        ? const Color(0xFF18181B)
        : const Color(0xFFFFFFFF);

enum ColorFormat { hex, rgb, hsl }

String formatColorValue(Color color, ColorFormat format) => switch (format) {
      ColorFormat.hex => formatColorHex(color),
      ColorFormat.rgb => formatColorRgb(color),
      ColorFormat.hsl => formatColorHsl(color),
    };
