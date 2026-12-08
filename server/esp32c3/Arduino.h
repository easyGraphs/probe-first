// Arduino API for the emulated ESP32 chips. A small bare-metal runtime: the usual
// sketch functions, without Wi-Fi, Bluetooth, FreeRTOS, interrupts or String.
//
// The build defines what differs between chips (see chips.json and compile.mjs):
// LED_BUILTIN, RX, TX, and A0, A1... for the ADC-capable pins.
#pragma once
#include <stddef.h>
#include <stdint.h>

#define HIGH 1
#define LOW 0
#define INPUT 0x01
#define OUTPUT 0x03
#define INPUT_PULLUP 0x05
#define INPUT_PULLDOWN 0x09
#define LSBFIRST 0
#define MSBFIRST 1
#define DEC 10
#define HEX 16
#define OCT 8
#define BIN 2
#define PI 3.14159265358979
#define F(text) (text)

typedef uint8_t byte;
typedef bool boolean;
typedef uint16_t word;

void setup();
void loop();

void pinMode(uint8_t pin, uint8_t mode);
void digitalWrite(uint8_t pin, uint8_t value);
int digitalRead(uint8_t pin);
/** 12-bit reading, 0..4095 across 0..3.3 V. ADC-capable pins only (A0, A1...); 0 on any other. */
int analogRead(uint8_t pin);
/** 8-bit PWM at 1 kHz on any pin; up to six pins at once. */
void analogWrite(uint8_t pin, int duty);
void analogWriteFrequency(uint32_t hz);
/** Square wave on a pin until noTone(), or for `duration` ms if given. Uses one of the six PWM channels. */
void tone(uint8_t pin, unsigned int frequency, unsigned long duration = 0);
void noTone(uint8_t pin);
/** Repeating pulse: `periodUs` long, high for `highUs`. For servos and custom PWM. */
void pulseOut(uint8_t pin, uint32_t periodUs, uint32_t highUs);

unsigned long millis();
unsigned long micros();
void delay(unsigned long ms);
void delayMicroseconds(unsigned int us);

/** Length in microseconds of the next pulse at `state` on a pin; 0 if none arrives within `timeout` µs. */
unsigned long pulseIn(uint8_t pin, uint8_t state, unsigned long timeout = 1000000UL);

void shiftOut(uint8_t dataPin, uint8_t clockPin, uint8_t bitOrder, uint8_t value);
uint8_t shiftIn(uint8_t dataPin, uint8_t clockPin, uint8_t bitOrder);
long map(long x, long inMin, long inMax, long outMin, long outMax);
long random(long max);
long random(long min, long max);
void randomSeed(unsigned long seed);

// The result type is taken from values, not from a and b: for two arguments of one type,
// decltype(a < b ? a : b) is a reference, and the function would return one to its own argument.
template <class T, class U> constexpr auto min(T a, U b) -> decltype(false ? T() : U()) { return a < b ? a : b; }
template <class T, class U> constexpr auto max(T a, U b) -> decltype(false ? T() : U()) { return a > b ? a : b; }
template <class T> constexpr T abs(T v) { return v < 0 ? -v : v; }
#define constrain(v, lo, hi) ((v) < (lo) ? (lo) : ((v) > (hi) ? (hi) : (v)))
#define bitRead(value, bit) (((value) >> (bit)) & 1)
#define bitSet(value, bit) ((value) |= (1UL << (bit)))
#define bitClear(value, bit) ((value) &= ~(1UL << (bit)))
#define bitWrite(value, bit, b) ((b) ? bitSet(value, bit) : bitClear(value, bit))
#define bit(b) (1UL << (b))
#define lowByte(w) ((uint8_t)((w) & 0xff))
#define highByte(w) ((uint8_t)((w) >> 8))

class Print {
 public:
  virtual size_t write(uint8_t c) = 0;
  size_t write(const char* text);
  size_t print(const char* text);
  size_t print(char c);
  size_t print(unsigned char value, int base = DEC);
  size_t print(int value, int base = DEC);
  size_t print(unsigned int value, int base = DEC);
  size_t print(long value, int base = DEC);
  size_t print(unsigned long value, int base = DEC);
  size_t print(double value, int digits = 2);
  size_t print(bool value) { return print((int)value); }
  size_t println() { return write('\r') + write('\n'); }
  template <class T> size_t println(T value) { size_t n = print(value); return n + println(); }
  template <class T> size_t println(T value, int format) { size_t n = print(value, format); return n + println(); }
};

class HardwareSerial : public Print {
 public:
  void begin(unsigned long) {}
  void end() {}
  void flush() {}
  int available();
  int read();
  size_t write(uint8_t c) override;
  using Print::write;
  explicit operator bool() const { return true; }
};

extern HardwareSerial Serial;
