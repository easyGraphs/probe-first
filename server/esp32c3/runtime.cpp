// Bare-metal Arduino runtime for the emulated ESP32 chips (C3, C6, H2, S3).
// The build passes the chip in as CPU_HZ, PIN_SLOTS and ADC_SLOTS; see chips.json and compile.mjs.
#include "Arduino.h"

#define REG(addr) (*(volatile uint32_t*)(addr))

// ESP32-C3 register addresses; the emulator uses the same layout for every chip.
#define UART_FIFO REG(0x60000000)
#define UART_STATUS REG(0x6000001C)
#define GPIO_OUT_W1TS REG(0x60004008)
#define GPIO_OUT_W1TC REG(0x6000400C)
#define GPIO_ENABLE_W1TS REG(0x60004024)
#define GPIO_ENABLE_W1TC REG(0x60004028)
#define GPIO_IN REG(0x6000403C)
#define IO_MUX_PIN(n) REG(0x60009004 + 4 * (n))
#define SYSTIMER_UNIT0_OP REG(0x60023004)
#define SYSTIMER_TARGET0_HI REG(0x6002301C)
#define SYSTIMER_TARGET0_LO REG(0x60023020)
#define SYSTIMER_VALUE_HI REG(0x60023040)
#define SYSTIMER_VALUE_LO REG(0x60023044)
// Simplified blocks provided by the emulator in place of SAR ADC and LEDC.
#define ADC_START REG(0x60040020)
#define ADC_DATA REG(0x6004002C)
#define PWM_PIN(ch) REG(0x60019000 + 16 * (ch))
#define PWM_PERIOD(ch) REG(0x60019004 + 16 * (ch))
#define PWM_HIGH(ch) REG(0x60019008 + 16 * (ch))

#define FUN_WPD (1 << 7)
#define FUN_WPU (1 << 8)
#define FUN_IE (1 << 9)
#define TICKS_PER_US 16
#define CYCLES_PER_US (CPU_HZ / 1000000UL)
#define PWM_CHANNELS 6
#define NO_PIN 0xFF

// The emulator has 32 pin slots. This table gives the slot of each GPIO number, or -1 for a
// number the chip does not bring out.
static const int8_t pinSlots[] = PIN_SLOTS;
static inline int slotOf(uint8_t pin) { return pin < sizeof(pinSlots) ? pinSlots[pin] : -1; }

static void toneService();

extern "C" {
extern uint32_t __data_start, __data_end, __data_load, __bss_start, __bss_end;
extern void (*__init_array_start[])();
extern void (*__init_array_end[])();

void* memcpy(void* dst, const void* src, size_t n) {
  char* d = (char*)dst;
  const char* s = (const char*)src;
  while (n--) *d++ = *s++;
  return dst;
}
void* memmove(void* dst, const void* src, size_t n) {
  char* d = (char*)dst;
  const char* s = (const char*)src;
  if (d < s) while (n--) *d++ = *s++;
  else while (n--) d[n] = s[n];
  return dst;
}
void* memset(void* dst, int c, size_t n) {
  char* d = (char*)dst;
  while (n--) *d++ = (char)c;
  return dst;
}
int memcmp(const void* a, const void* b, size_t n) {
  const unsigned char* x = (const unsigned char*)a;
  const unsigned char* y = (const unsigned char*)b;
  for (; n--; x++, y++) if (*x != *y) return *x - *y;
  return 0;
}
size_t strlen(const char* s) {
  size_t n = 0;
  while (s[n]) n++;
  return n;
}
void __cxa_pure_virtual() { for (;;) {} }
void* __dso_handle = 0;
int atexit(void (*)()) { return 0; }

void _start_c() {
  for (uint32_t *src = &__data_load, *dst = &__data_start; dst < &__data_end;) *dst++ = *src++;
  for (uint32_t* p = &__bss_start; p < &__bss_end;) *p++ = 0;
  for (void (**f)() = __init_array_start; f < __init_array_end; f++) (*f)();
  setup();
  for (;;) {
    loop();
    toneService();
  }
}
}

// ---------------------------------------------------------------- time

static uint64_t ticks() {
  SYSTIMER_UNIT0_OP = 1u << 30;
  return ((uint64_t)SYSTIMER_VALUE_HI << 32) | SYSTIMER_VALUE_LO;
}

static void sleepUntil(uint64_t target) {
  SYSTIMER_TARGET0_HI = (uint32_t)(target >> 32);
  SYSTIMER_TARGET0_LO = (uint32_t)target;
  while (ticks() < target) __asm__ volatile("wfi");
}

unsigned long micros() { return (unsigned long)(ticks() / TICKS_PER_US); }
unsigned long millis() { return (unsigned long)(ticks() / (TICKS_PER_US * 1000)); }
// A tone() with a duration has to stop on time even in the middle of a delay().
static uint8_t tonePin = 0xFF;
static uint64_t toneEnd = 0;

void delay(unsigned long ms) {
  uint64_t end = ticks() + (uint64_t)ms * 1000 * TICKS_PER_US;
  if (tonePin != 0xFF && toneEnd < end) {
    sleepUntil(toneEnd);
    noTone(tonePin);
  }
  sleepUntil(end);
}
void delayMicroseconds(unsigned int us) { sleepUntil(ticks() + (uint64_t)us * TICKS_PER_US); }

unsigned long pulseIn(uint8_t pin, uint8_t state, unsigned long timeout) {
  unsigned long start = micros();
  // let a pulse that is already under way finish, wait for the next one, then time it
  while (digitalRead(pin) == state) if (micros() - start > timeout) return 0;
  while (digitalRead(pin) != state) if (micros() - start > timeout) return 0;
  unsigned long rise = micros();
  while (digitalRead(pin) == state) if (micros() - start > timeout) return 0;
  return micros() - rise;
}

// ---------------------------------------------------------------- GPIO

static uint8_t pwmPin[PWM_CHANNELS] = {NO_PIN, NO_PIN, NO_PIN, NO_PIN, NO_PIN, NO_PIN};
static uint32_t pwmPeriod = CPU_HZ / 1000;

static void pwmDetach(uint8_t pin) {
  for (int ch = 0; ch < PWM_CHANNELS; ch++) {
    if (pwmPin[ch] == pin) {
      pwmPin[ch] = NO_PIN;
      PWM_PIN(ch) = NO_PIN;
    }
  }
}

void pinMode(uint8_t pin, uint8_t mode) {
  int slot = slotOf(pin);
  if (slot < 0) return;
  pwmDetach(pin);
  uint32_t mux = FUN_IE;
  if (mode == INPUT_PULLUP) mux |= FUN_WPU;
  if (mode == INPUT_PULLDOWN) mux |= FUN_WPD;
  IO_MUX_PIN(slot) = mux;
  if (mode == OUTPUT) GPIO_ENABLE_W1TS = 1u << slot;
  else GPIO_ENABLE_W1TC = 1u << slot;
}

void digitalWrite(uint8_t pin, uint8_t value) {
  int slot = slotOf(pin);
  if (slot < 0) return;
  pwmDetach(pin);
  if (value) GPIO_OUT_W1TS = 1u << slot;
  else GPIO_OUT_W1TC = 1u << slot;
}

int digitalRead(uint8_t pin) {
  int slot = slotOf(pin);
  return slot < 0 ? 0 : (GPIO_IN >> slot) & 1;
}

int analogRead(uint8_t pin) {
  int slot = slotOf(pin);
  if (slot < 0 || !((ADC_SLOTS >> slot) & 1)) return 0;
  ADC_START = (1u << 29) | ((uint32_t)slot << 24);
  return ADC_DATA & 0xFFF;
}

void analogWriteFrequency(uint32_t hz) {
  if (hz) pwmPeriod = CPU_HZ / hz;
}

void analogWrite(uint8_t pin, int duty) {
  int slot = slotOf(pin);
  if (slot < 0) return;
  if (duty < 0) duty = 0;
  if (duty > 255) duty = 255;
  int channel = -1;
  for (int ch = 0; ch < PWM_CHANNELS; ch++) if (pwmPin[ch] == pin) channel = ch;
  if (channel < 0) {
    for (int ch = 0; ch < PWM_CHANNELS && channel < 0; ch++) if (pwmPin[ch] == NO_PIN) channel = ch;
    if (channel < 0) return;
    pwmPin[channel] = pin;
    GPIO_ENABLE_W1TS = 1u << slot;
    PWM_PERIOD(channel) = pwmPeriod;
    PWM_HIGH(channel) = (uint32_t)((uint64_t)pwmPeriod * duty / 255);
    PWM_PIN(channel) = slot;
    return;
  }
  // The pin may have been left on another period by tone() or analogWriteFrequency().
  PWM_PERIOD(channel) = pwmPeriod;
  PWM_HIGH(channel) = (uint32_t)((uint64_t)pwmPeriod * duty / 255);
}

/** Puts `pin` on a PWM channel (its own if it has one) with the given timing, in clock cycles. */
static void pwmStart(uint8_t pin, uint32_t period, uint32_t high) {
  int slot = slotOf(pin);
  if (slot < 0) return;
  int channel = -1;
  for (int ch = 0; ch < PWM_CHANNELS; ch++) if (pwmPin[ch] == pin) channel = ch;
  for (int ch = 0; ch < PWM_CHANNELS && channel < 0; ch++) if (pwmPin[ch] == NO_PIN) channel = ch;
  if (channel < 0) return;
  PWM_PERIOD(channel) = period;
  PWM_HIGH(channel) = high;
  if (pwmPin[channel] != pin) {
    pwmPin[channel] = pin;
    GPIO_ENABLE_W1TS = 1u << slot;
    PWM_PIN(channel) = slot;
  }
}

void pulseOut(uint8_t pin, uint32_t periodUs, uint32_t highUs) {
  pwmStart(pin, periodUs * CYCLES_PER_US, highUs * CYCLES_PER_US);
}

void noTone(uint8_t pin) {
  if (slotOf(pin) < 0) return;
  if (tonePin == pin) tonePin = NO_PIN;
  digitalWrite(pin, LOW);
}

void tone(uint8_t pin, unsigned int frequency, unsigned long duration) {
  if (!frequency) return noTone(pin);
  uint32_t period = CPU_HZ / frequency;
  pwmStart(pin, period, period / 2);
  tonePin = duration ? pin : NO_PIN;
  toneEnd = ticks() + (uint64_t)duration * 1000 * TICKS_PER_US;
}

/** Ends a timed tone between loop() runs; delay() does the same, as there are no interrupts. */
static void toneService() {
  if (tonePin != NO_PIN && ticks() >= toneEnd) noTone(tonePin);
}

void shiftOut(uint8_t dataPin, uint8_t clockPin, uint8_t bitOrder, uint8_t value) {
  for (int i = 0; i < 8; i++) {
    digitalWrite(dataPin, bitOrder == LSBFIRST ? (value >> i) & 1 : (value >> (7 - i)) & 1);
    digitalWrite(clockPin, HIGH);
    digitalWrite(clockPin, LOW);
  }
}

uint8_t shiftIn(uint8_t dataPin, uint8_t clockPin, uint8_t bitOrder) {
  uint8_t value = 0;
  for (int i = 0; i < 8; i++) {
    digitalWrite(clockPin, HIGH);
    if (digitalRead(dataPin)) value |= bitOrder == LSBFIRST ? 1 << i : 1 << (7 - i);
    digitalWrite(clockPin, LOW);
  }
  return value;
}

// ---------------------------------------------------------------- maths

long map(long x, long inMin, long inMax, long outMin, long outMax) {
  if (inMax == inMin) return outMin;
  return (x - inMin) * (outMax - outMin) / (inMax - inMin) + outMin;
}

static uint32_t rng = 0x12345678;
void randomSeed(unsigned long seed) { if (seed) rng = seed; }
long random(long max) {
  if (max <= 0) return 0;
  rng ^= rng << 13;
  rng ^= rng >> 17;
  rng ^= rng << 5;
  return (long)(rng % (uint32_t)max);
}
long random(long min, long max) { return max <= min ? min : min + random(max - min); }

// --------------------------------------------------------------- serial

HardwareSerial Serial;

size_t HardwareSerial::write(uint8_t c) {
  UART_FIFO = c;
  return 1;
}
int HardwareSerial::available() { return UART_STATUS & 0x3FF; }
int HardwareSerial::read() { return available() ? (int)(UART_FIFO & 0xFF) : -1; }

size_t Print::write(const char* text) {
  size_t n = 0;
  while (*text) n += write((uint8_t)*text++);
  return n;
}
size_t Print::print(const char* text) { return write(text); }
size_t Print::print(char c) { return write((uint8_t)c); }

size_t Print::print(unsigned long value, int base) {
  char buf[33];
  char* p = buf + sizeof(buf) - 1;
  *p = 0;
  if (base < 2 || base > 16) base = 10;
  do {
    unsigned digit = value % base;
    *--p = digit < 10 ? '0' + digit : 'A' + digit - 10;
    value /= base;
  } while (value);
  return write(p);
}
size_t Print::print(long value, int base) {
  if (base == 10 && value < 0) return write('-') + print((unsigned long)-value, 10);
  return print((unsigned long)value, base);
}
size_t Print::print(int value, int base) { return print((long)value, base); }
size_t Print::print(unsigned int value, int base) { return print((unsigned long)value, base); }
size_t Print::print(unsigned char value, int base) { return print((unsigned long)value, base); }

size_t Print::print(double value, int digits) {
  size_t n = 0;
  if (value < 0) {
    n += write('-');
    value = -value;
  }
  double rounding = 0.5;
  for (int i = 0; i < digits; i++) rounding /= 10;
  value += rounding;
  unsigned long whole = (unsigned long)value;
  n += print(whole, 10);
  if (digits > 0) n += write('.');
  double rest = value - whole;
  while (digits-- > 0) {
    rest *= 10;
    unsigned digit = (unsigned)rest;
    n += write((uint8_t)('0' + digit));
    rest -= digit;
  }
  return n;
}

// ------------------------------------------------------------- WS2812

#include "Adafruit_NeoPixel.h"

// Pulse-train transmitter provided by the emulator in place of the RMT peripheral.
#define PULSE_PIN REG(0x60016000)
#define PULSE_DATA REG(0x60016004)
#define PULSE_START REG(0x60016008)
#define PULSE_BUSY REG(0x6001600C)

void Adafruit_NeoPixel::begin() {
  pinMode(pin, OUTPUT);
  digitalWrite(pin, LOW);
}

void Adafruit_NeoPixel::setPixelColor(uint16_t i, uint8_t r, uint8_t g, uint8_t b) {
  if (i >= count) return;
  rgb[i][0] = r;
  rgb[i][1] = g;
  rgb[i][2] = b;
}

uint32_t Adafruit_NeoPixel::getPixelColor(uint16_t i) const {
  return i < count ? Color(rgb[i][0], rgb[i][1], rgb[i][2]) : 0;
}

void Adafruit_NeoPixel::fill(uint32_t color, uint16_t first, uint16_t n) {
  uint16_t end = n ? first + n : count;
  for (uint16_t i = first; i < end && i < count; i++) setPixelColor(i, color);
}

void Adafruit_NeoPixel::show() {
  int slot = pin < 0 ? -1 : slotOf(pin);
  if (slot < 0) return;
  PULSE_PIN = slot;
  for (uint16_t i = 0; i < count; i++) {
    uint8_t r = (rgb[i][0] * (brightness + 1)) >> 8;
    uint8_t g = (rgb[i][1] * (brightness + 1)) >> 8;
    uint8_t b = (rgb[i][2] * (brightness + 1)) >> 8;
    PULSE_DATA = rgbOrder ? r : g;
    PULSE_DATA = rgbOrder ? g : r;
    PULSE_DATA = b;
  }
  PULSE_START = 1;
  while (PULSE_BUSY) {}
  delayMicroseconds(300);  // hold the line low so the pixels latch
}

uint32_t Adafruit_NeoPixel::ColorHSV(uint16_t hue, uint8_t sat, uint8_t val) {
  uint8_t r, g, b;
  hue = (hue * 1530L + 32768) / 65536;
  if (hue < 510) {
    b = 0;
    if (hue < 255) { r = 255; g = hue; }
    else { r = 510 - hue; g = 255; }
  } else if (hue < 1020) {
    r = 0;
    if (hue < 765) { g = 255; b = hue - 510; }
    else { g = 1020 - hue; b = 255; }
  } else if (hue < 1530) {
    g = 0;
    if (hue < 1275) { r = hue - 1020; b = 255; }
    else { r = 255; b = 1530 - hue; }
  } else {
    r = 255; g = b = 0;
  }
  uint32_t v1 = 1 + val;
  uint16_t s1 = 1 + sat;
  uint8_t s2 = 255 - sat;
  return ((((((r * s1) >> 8) + s2) * v1) & 0xff00) << 8) | (((((g * s1) >> 8) + s2) * v1) & 0xff00) |
         (((((b * s1) >> 8) + s2) * v1) >> 8);
}

// ---------------------------------------------------- HD44780 character LCD

#include "LiquidCrystal.h"

void LiquidCrystal::pulse(uint8_t bits) {
  int n = fourBit ? 4 : 8;
  for (int i = 0; i < n; i++) digitalWrite(pins[i], (bits >> i) & 1);
  digitalWrite(enable, HIGH);
  delayMicroseconds(1);
  digitalWrite(enable, LOW);
  delayMicroseconds(50);
}

void LiquidCrystal::send(uint8_t value, bool data) {
  digitalWrite(rs, data);
  if (fourBit) {
    pulse(value >> 4);
    pulse(value & 0x0F);
  } else {
    pulse(value);
  }
}

void LiquidCrystal::begin(uint8_t, uint8_t rows) {
  lines = rows;
  pinMode(rs, OUTPUT);
  pinMode(enable, OUTPUT);
  if (rw != 255) {
    pinMode(rw, OUTPUT);
    digitalWrite(rw, LOW);
  }
  for (int i = 0; i < (fourBit ? 4 : 8); i++) pinMode(pins[i], OUTPUT);
  digitalWrite(rs, LOW);
  digitalWrite(enable, LOW);
  delay(50);
  uint8_t function = (fourBit ? 0x20 : 0x30) | (rows > 1 ? 0x08 : 0);
  if (fourBit) {
    // The datasheet's reset sequence: three times "8-bit", then switch to 4-bit.
    pulse(0x03); delay(5);
    pulse(0x03); delay(5);
    pulse(0x03); delayMicroseconds(150);
    pulse(0x02);
  } else {
    command(function); delay(5);
    command(function); delayMicroseconds(150);
    command(function);
  }
  command(function);
  control = 0x04;
  command(0x08 | control);
  clear();
  mode = 0x02;
  command(0x04 | mode);
}

void LiquidCrystal::clear() {
  command(0x01);
  delay(2);
}

void LiquidCrystal::home() {
  command(0x02);
  delay(2);
}

void LiquidCrystal::setCursor(uint8_t col, uint8_t row) {
  if (row >= lines) row = lines - 1;
  command(0x80 | (col + (row ? 0x40 : 0)));
}

void LiquidCrystal::createChar(uint8_t slot, const uint8_t rows[8]) {
  command(0x40 | ((slot & 7) << 3));
  for (int i = 0; i < 8; i++) write(rows[i]);
  command(0x80);
}
