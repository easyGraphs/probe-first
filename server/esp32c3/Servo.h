// Servo driver for the emulated ESP32-C3 with the Arduino Servo API, so the
// same sketch runs on either chip. Each servo uses one of the six PWM channels.
#pragma once
#include <Arduino.h>

class Servo {
 public:
  uint8_t attach(int pin, int minUs = 544, int maxUs = 2400) {
    pin_ = pin;
    min_ = minUs;
    max_ = maxUs;
    writeMicroseconds(us_);
    return 1;
  }
  void detach() {
    if (pin_ >= 0) digitalWrite(pin_, LOW);
    pin_ = -1;
  }
  bool attached() const { return pin_ >= 0; }
  /** 0-180 is an angle; larger values are taken as a pulse width in microseconds. */
  void write(int value) {
    if (value >= 200) return writeMicroseconds(value);
    if (value < 0) value = 0;
    if (value > 180) value = 180;
    writeMicroseconds(min_ + (long)(max_ - min_) * value / 180);
  }
  void writeMicroseconds(int us) {
    us_ = us;
    if (pin_ >= 0) pulseOut(pin_, 20000, us);
  }
  /** Rounded, so that read() returns the angle that was written. */
  int read() const { return ((long)(us_ - min_) * 180 + (max_ - min_) / 2) / (max_ - min_); }
  int readMicroseconds() const { return us_; }

 private:
  int pin_ = -1;
  int min_ = 544;
  int max_ = 2400;
  int us_ = 1472;
};
