// HD44780 character-LCD driver for the emulated ESP32-C3, with the standard
// LiquidCrystal API so the same sketch runs on either chip.
#pragma once
#include <Arduino.h>

class LiquidCrystal : public Print {
 public:
  LiquidCrystal(uint8_t rs, uint8_t enable, uint8_t d4, uint8_t d5, uint8_t d6, uint8_t d7)
      : rs(rs), rw(255), enable(enable), fourBit(true), pins{d4, d5, d6, d7, 0, 0, 0, 0} {}
  LiquidCrystal(uint8_t rs, uint8_t rw, uint8_t enable, uint8_t d4, uint8_t d5, uint8_t d6, uint8_t d7)
      : rs(rs), rw(rw), enable(enable), fourBit(true), pins{d4, d5, d6, d7, 0, 0, 0, 0} {}
  LiquidCrystal(uint8_t rs, uint8_t enable, uint8_t d0, uint8_t d1, uint8_t d2, uint8_t d3, uint8_t d4, uint8_t d5,
                uint8_t d6, uint8_t d7)
      : rs(rs), rw(255), enable(enable), fourBit(false), pins{d0, d1, d2, d3, d4, d5, d6, d7} {}

  void begin(uint8_t cols, uint8_t rows);
  void clear();
  void home();
  void setCursor(uint8_t col, uint8_t row);
  void display() { control |= 0x04; command(0x08 | control); }
  void noDisplay() { control &= ~0x04; command(0x08 | control); }
  void cursor() { control |= 0x02; command(0x08 | control); }
  void noCursor() { control &= ~0x02; command(0x08 | control); }
  void blink() { control |= 0x01; command(0x08 | control); }
  void noBlink() { control &= ~0x01; command(0x08 | control); }
  void scrollDisplayLeft() { command(0x18); }
  void scrollDisplayRight() { command(0x1C); }
  void leftToRight() { mode |= 0x02; command(0x04 | mode); }
  void rightToLeft() { mode &= ~0x02; command(0x04 | mode); }
  void autoscroll() { mode |= 0x01; command(0x04 | mode); }
  void noAutoscroll() { mode &= ~0x01; command(0x04 | mode); }
  void createChar(uint8_t slot, const uint8_t rows[8]);
  void command(uint8_t value) { send(value, false); }
  size_t write(uint8_t value) override { send(value, true); return 1; }
  using Print::write;

 private:
  void send(uint8_t value, bool data);
  void pulse(uint8_t bits);
  uint8_t rs, rw, enable;
  bool fourBit;
  uint8_t pins[8];
  uint8_t control = 0x04;
  uint8_t mode = 0x02;
  uint8_t lines = 2;
};
