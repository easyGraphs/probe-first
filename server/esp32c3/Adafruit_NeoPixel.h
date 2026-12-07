// WS2812 driver for the emulated ESP32-C3, with the Adafruit_NeoPixel API so
// the same sketch runs on either chip. Up to 64 pixels per strip.
#pragma once
#include <Arduino.h>

#define NEO_RGB 0x06
#define NEO_GRB 0x52
#define NEO_KHZ800 0x0000
#define NEO_KHZ400 0x0100

class Adafruit_NeoPixel {
 public:
  static const uint16_t MAX_PIXELS = 64;

  Adafruit_NeoPixel(uint16_t n, int16_t pin, uint16_t type = NEO_GRB + NEO_KHZ800)
      : count(n > MAX_PIXELS ? MAX_PIXELS : n), pin(pin), rgbOrder((type & 0xFF) == NEO_RGB) {}

  void begin();
  void show();
  void setPixelColor(uint16_t i, uint8_t r, uint8_t g, uint8_t b);
  void setPixelColor(uint16_t i, uint32_t color) { setPixelColor(i, color >> 16, color >> 8, color); }
  uint32_t getPixelColor(uint16_t i) const;
  void fill(uint32_t color = 0, uint16_t first = 0, uint16_t n = 0);
  void clear() { fill(0); }
  void setBrightness(uint8_t b) { brightness = b; }
  uint8_t getBrightness() const { return brightness; }
  uint16_t numPixels() const { return count; }

  static uint32_t Color(uint8_t r, uint8_t g, uint8_t b) { return ((uint32_t)r << 16) | ((uint32_t)g << 8) | b; }
  static uint32_t ColorHSV(uint16_t hue, uint8_t sat = 255, uint8_t val = 255);
  static uint32_t gamma32(uint32_t color) { return color; }

 private:
  uint16_t count;
  int16_t pin;
  bool rgbOrder;
  uint8_t brightness = 255;
  uint8_t rgb[MAX_PIXELS][3] = {};
};
