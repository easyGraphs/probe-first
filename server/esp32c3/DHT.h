// DHT11 / DHT22 driver for the emulated ESP32-C3 with the API of the Adafruit
// DHT library, so the same sketch runs on either chip.
#pragma once
#include <Arduino.h>

#define DHT11 11
#define DHT12 12
#define DHT21 21
#define DHT22 22
#define AM2301 21

class DHT {
 public:
  DHT(uint8_t pin, uint8_t type, uint8_t = 6) : pin_(pin), type_(type) {}

  void begin(uint8_t = 55) {
    pinMode(pin_, INPUT_PULLUP);
    lastRead_ = millis() - 2000;
  }

  /** Celsius, or Fahrenheit when asked. NAN if the sensor did not answer. */
  float readTemperature(bool fahrenheit = false, bool force = false) {
    if (!read(force)) return __builtin_nanf("");
    float c;
    if (type_ == DHT11) {
      c = data_[2] + (data_[3] & 0x0f) * 0.1f;
      if (data_[2] & 0x80) c = -1 - c;
    } else {
      c = (((uint16_t)(data_[2] & 0x7f) << 8) | data_[3]) * 0.1f;
      if (data_[2] & 0x80) c = -c;
    }
    return fahrenheit ? convertCtoF(c) : c;
  }

  float readHumidity(bool force = false) {
    if (!read(force)) return __builtin_nanf("");
    if (type_ == DHT11) return data_[0] + data_[1] * 0.1f;
    return (((uint16_t)data_[0] << 8) | data_[1]) * 0.1f;
  }

  float convertCtoF(float c) { return c * 1.8f + 32; }
  float convertFtoC(float f) { return (f - 32) * 0.55555f; }

  /** Takes a reading, at most once every two seconds unless forced. */
  bool read(bool force = false) {
    unsigned long now = millis();
    if (!force && now - lastRead_ < 2000) return ok_;
    lastRead_ = now;
    ok_ = false;
    for (int i = 0; i < 5; i++) data_[i] = 0;

    pinMode(pin_, INPUT_PULLUP);
    delay(1);
    pinMode(pin_, OUTPUT);
    digitalWrite(pin_, LOW);
    if (type_ == DHT11) delay(20); else delayMicroseconds(1100);
    pinMode(pin_, INPUT_PULLUP);
    delayMicroseconds(55);

    if (!pulse(LOW) || !pulse(HIGH)) return false;
    for (int i = 0; i < 40; i++) {
      unsigned long low = pulse(LOW);
      unsigned long high = pulse(HIGH);
      if (!low || !high) return false;
      data_[i / 8] <<= 1;
      if (high > low) data_[i / 8] |= 1;
    }
    ok_ = data_[4] == ((data_[0] + data_[1] + data_[2] + data_[3]) & 0xff);
    return ok_;
  }

 private:
  /** How long the line stays at `level`, in microseconds (at least 1); 0 on timeout. */
  unsigned long pulse(uint8_t level) {
    unsigned long start = micros();
    while (digitalRead(pin_) == level) {
      if (micros() - start > 1000) return 0;
    }
    unsigned long length = micros() - start;
    return length ? length : 1;
  }

  uint8_t pin_, type_;
  uint8_t data_[5] = {0, 0, 0, 0, 0};
  unsigned long lastRead_ = 0;
  bool ok_ = false;
};

inline bool isnan(float value) { return value != value; }
