/*
 * Wren 85 rate-mode flight firmware for the STM32F411CEU6 on the Wren 85 flight controller.
 *
 * What it does, in order:
 *   1. Clocks the MCU at 96 MHz from the 8 MHz crystal (Y1).
 *   2. Drives the four brushed-motor MOSFET gates with 32 kHz PWM from TIM3 and TIM4.
 *   3. Samples the ICM-42688-P gyro over SPI1 at 1 kHz.
 *   4. Takes stick commands as CRSF frames on the USART2 pads at 420 kbaud.
 *   5. Closes a PI rate loop on each axis and mixes the result onto the motors.
 *   6. Disarms on link loss, a silent gyro or a cell under 3.0 V.
 *
 * The on-board SX1281 receiver (SPI2) is left in reset: this firmware flies from an external
 * CRSF receiver on the UART2 pads. Every pin comes from pins.h. All arithmetic is integer.
 */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "pins.h"

/* 96 MHz core and APB2, 48 MHz APB1; the APB1 timers run at twice their bus, 96 MHz. */
#define CORE_HZ 96000000u
#define APB1_HZ 48000000u
#define LOOP_HZ 1000u

/* Brushed PWM: 96 MHz / 3000 = 32 kHz, above hearing and well inside the SI2302's switching range. */
#define PWM_TOP 3000

/* ICM-42688-P, user bank 0 (DS-000347). */
#define ICM_DEVICE_CONFIG 0x11u
#define ICM_GYRO_DATA_X1 0x25u
#define ICM_PWR_MGMT0 0x4Eu
#define ICM_GYRO_CONFIG0 0x4Fu
#define ICM_WHO_AM_I 0x75u
#define ICM_WHO_AM_I_VALUE 0x47u
#define ICM_READ 0x80u
/* +-2000 deg/s full scale: 16.4 LSB per deg/s, held as tenths. */
#define GYRO_LSB_PER_DPS_X10 164

/* CRSF (the ExpressLRS serial protocol). */
#define CRSF_BAUD 420000u
#define CRSF_SYNC 0xC8u
#define CRSF_TYPE_RC_CHANNELS 0x16u
#define CRSF_RC_PAYLOAD 22u
#define CRSF_MIN 172
#define CRSF_MID 992
#define CRSF_MAX 1811
#define LINK_TIMEOUT_MS 100u

/* Largest commanded rate at full stick, deg/s. */
#define MAX_RATE_DPS 600

/* Rate-loop gains in PWM counts per deg/s (and per deg/s-second), as 8.8 fixed point: starting values, to be tuned in flight. */
#define KP_Q8 { 384, 384, 640 }
#define KI_Q8 { 512, 512, 384 }
#define INTEGRAL_LIMIT (PWM_TOP / 4)

/* Cell voltage: 12-bit ADC on a 3.3 V reference behind the R4/R5 halving divider. */
#define CELL_CUTOFF_MV 3000u

enum { ROLL, PITCH, YAW, AXES };
enum { MOTORS = 4 };

/*
 * Mixer in the airframe's axes (+X nose, +Y left, +Z up; rates by the right-hand rule, so
 * positive roll is right side down, positive pitch is nose down, positive yaw is nose left).
 * A positive yaw demand speeds the two clockwise propellers, whose reaction turns the body
 * counter-clockwise.
 */
static const int8_t mixer[MOTORS][AXES] = {
  /* 1 rear-right, CW   */ {-1, +1, +1},
  /* 2 front-right, CCW */ {-1, -1, -1},
  /* 3 rear-left, CCW   */ {+1, +1, -1},
  /* 4 front-left, CW   */ {+1, -1, +1},
};

/*
 * Sign of each gyro axis in airframe axes. U2 sits unrotated on the top side of the board.
 * These signs have not been checked on hardware: confirm them on the first board, props off,
 * by tilting it about each axis and watching the reported rate.
 */
static const int8_t gyro_sign[AXES] = {+1, +1, +1};

static volatile uint32_t millis;
static volatile bool tick;

void SysTick_Handler(void) {
  millis += 1000u / LOOP_HZ;
  tick = true;
}

static void pin_mode(pin_t pin, uint32_t mode) {
  pin.port->MODER = (pin.port->MODER & ~(3u << (pin.pin * 2u))) | (mode << (pin.pin * 2u));
}

static void pin_alternate(pin_t pin) {
  volatile uint32_t *afr = &pin.port->AFR[pin.pin / 8u];
  uint32_t shift = (pin.pin % 8u) * 4u;
  *afr = (*afr & ~(0xFu << shift)) | ((uint32_t)pin.af << shift);
  pin.port->OSPEEDR |= 2u << (pin.pin * 2u);
  pin_mode(pin, 2u);
}

static void pin_write(pin_t pin, bool high) {
  pin.port->BSRR = high ? (1u << pin.pin) : (1u << (pin.pin + 16u));
}

static void clock_init(void) {
  RCC_CR |= RCC_CR_HSEON;
  while (!(RCC_CR & RCC_CR_HSERDY)) {
  }
  /* 8 MHz / M 4 = 2 MHz; x N 96 = 192 MHz; / P 2 = 96 MHz core; / Q 4 = 48 MHz for USB. */
  RCC_PLLCFGR = 4u | (96u << 6) | (0u << 16) | RCC_PLLCFGR_SRC_HSE | (4u << 24);
  RCC_CR |= RCC_CR_PLLON;
  while (!(RCC_CR & RCC_CR_PLLRDY)) {
  }
  /* Three flash wait states at 96 MHz and 3.3 V, with prefetch and both caches. */
  FLASH_ACR = 3u | (1u << 8) | (1u << 9) | (1u << 10);
  RCC_CFGR = RCC_CFGR_PPRE1_DIV2 | RCC_CFGR_SW_PLL;
  while ((RCC_CFGR & (3u << 2)) != RCC_CFGR_SWS_PLL) {
  }
  RCC_AHB1ENR |= RCC_AHB1ENR_GPIOA | RCC_AHB1ENR_GPIOB | RCC_AHB1ENR_GPIOC;
  RCC_APB1ENR |= RCC_APB1ENR_TIM3 | RCC_APB1ENR_TIM4 | RCC_APB1ENR_USART2;
  RCC_APB2ENR |= RCC_APB2ENR_ADC1 | RCC_APB2ENR_SPI1;
  SYST_RVR = CORE_HZ / LOOP_HZ - 1u;
  SYST_CVR = 0u;
  SYST_CSR = 7u;
}

/* Both timers: PWM mode 1 with preload on the two channels each one drives, outputs off. */
static void motors_init(void) {
  pin_alternate(PIN_MOTOR1);
  pin_alternate(PIN_MOTOR2);
  pin_alternate(PIN_MOTOR3);
  pin_alternate(PIN_MOTOR4);
  TIM3->PSC = 0u;
  TIM3->ARR = PWM_TOP - 1;
  TIM3->CCMR2 = (6u << 4) | (1u << 3) | (6u << 12) | (1u << 11); /* CH3, CH4 */
  TIM3->CCER = (1u << 8) | (1u << 12);
  TIM4->PSC = 0u;
  TIM4->ARR = PWM_TOP - 1;
  TIM4->CCMR1 = (6u << 4) | (1u << 3) | (6u << 12) | (1u << 11); /* CH1, CH2 */
  TIM4->CCER = (1u << 0) | (1u << 4);
  TIM3->EGR = 1u;
  TIM4->EGR = 1u;
  TIM3->CR1 = (1u << 7) | 1u;
  TIM4->CR1 = (1u << 7) | 1u;
}

static void motors_write(const int32_t duty[MOTORS]) {
  TIM4->CCR2 = (uint32_t)duty[0]; /* MOTOR1, PB7 */
  TIM3->CCR3 = (uint32_t)duty[1]; /* MOTOR2, PB0 */
  TIM4->CCR1 = (uint32_t)duty[2]; /* MOTOR3, PB6 */
  TIM3->CCR4 = (uint32_t)duty[3]; /* MOTOR4, PB1 */
}

static uint8_t spi_transfer(uint8_t out) {
  while (!(SPI1->SR & SPI_SR_TXE)) {
  }
  *(volatile uint8_t *)&SPI1->DR = out;
  while (!(SPI1->SR & SPI_SR_RXNE)) {
  }
  return *(volatile uint8_t *)&SPI1->DR;
}

static void gyro_read(uint8_t reg, uint8_t *into, size_t count) {
  pin_write(PIN_GYRO_CS, false);
  spi_transfer(reg | ICM_READ);
  for (size_t index = 0; index < count; index += 1) {
    into[index] = spi_transfer(0u);
  }
  pin_write(PIN_GYRO_CS, true);
}

static void gyro_write(uint8_t reg, uint8_t value) {
  pin_write(PIN_GYRO_CS, false);
  spi_transfer(reg);
  spi_transfer(value);
  pin_write(PIN_GYRO_CS, true);
}

static void delay_ms(uint32_t duration) {
  uint32_t until = millis + duration;
  while ((int32_t)(until - millis) > 0) {
  }
}

/* SPI1 in mode 3 at 96 MHz / 8 = 12 MHz; then gyro on, low-noise, +-2000 deg/s at 1 kHz. */
static bool gyro_init(void) {
  pin_write(PIN_GYRO_CS, true);
  pin_mode(PIN_GYRO_CS, 1u);
  pin_alternate(PIN_GYRO_SCK);
  pin_alternate(PIN_GYRO_SDO);
  pin_alternate(PIN_GYRO_SDI);
  SPI1->CR1 = (1u << 0) | (1u << 1) | (1u << 2) | (2u << 3) | (1u << 8) | (1u << 9);
  SPI1->CR1 |= 1u << 6;
  gyro_write(ICM_DEVICE_CONFIG, 0x01u);
  delay_ms(2u);
  uint8_t identity = 0u;
  gyro_read(ICM_WHO_AM_I, &identity, 1u);
  if (identity != ICM_WHO_AM_I_VALUE) {
    return false;
  }
  gyro_write(ICM_GYRO_CONFIG0, 0x06u);
  gyro_write(ICM_PWR_MGMT0, 0x0Fu);
  delay_ms(45u);
  return true;
}

/* Body rates in deg/s, in airframe axes. */
static void gyro_rates(int32_t rate[AXES]) {
  uint8_t raw[6];
  gyro_read(ICM_GYRO_DATA_X1, raw, sizeof raw);
  for (int axis = 0; axis < AXES; axis += 1) {
    int16_t counts = (int16_t)((uint16_t)raw[axis * 2] << 8 | raw[axis * 2 + 1]);
    rate[axis] = gyro_sign[axis] * (int32_t)counts * 10 / GYRO_LSB_PER_DPS_X10;
  }
}

static void adc_init(void) {
  pin_mode(PIN_VBAT_ADC, 3u);
  ADC_CCR = 1u << 16; /* APB2 / 4 = 24 MHz, inside the ADC's 36 MHz limit. */
  ADC1->SMPR2 = 7u; /* 480 cycles on channel 0: the divider is 5 kOhm at the pin. */
  ADC1->SQR3 = 0u;
  ADC1->CR2 = 1u;
}

static uint32_t cell_millivolts(void) {
  ADC1->CR2 |= 1u << 30;
  while (!(ADC1->SR & ADC_SR_EOC)) {
  }
  return ADC1->DR * 3300u * 2u / 4095u;
}

static void serial_init(void) {
  pin_alternate(PIN_UART2_TX);
  pin_alternate(PIN_UART2_RX);
  USART2->BRR = (APB1_HZ + CRSF_BAUD / 2u) / CRSF_BAUD;
  USART2->CR1 = (1u << 13) | (1u << 5) | (1u << 2);
  NVIC_ISER1 = 1u << (USART2_IRQ - 32u);
}

static uint8_t crc8_dvb_s2(uint8_t crc, uint8_t byte) {
  crc ^= byte;
  for (int bit = 0; bit < 8; bit += 1) {
    crc = (crc & 0x80u) ? (uint8_t)((crc << 1) ^ 0xD5u) : (uint8_t)(crc << 1);
  }
  return crc;
}

/* Sticks and the arm switch, as CRSF sends them: 16 channels of 11 bits, packed LSB first. */
typedef struct {
  int16_t channel[5];
  uint32_t received_at;
  bool seen;
} link_t;

/* Written by the receive interrupt; the loop takes a copy with interrupts masked. */
static volatile link_t link;

/* Feeds one received byte to the CRSF framer; a frame that passes its CRC updates `link`. */
static void crsf_byte(uint8_t byte) {
  static uint8_t frame[2u + 62u];
  static uint8_t fill;
  if (fill == 0u && byte != CRSF_SYNC) {
    return;
  }
  if (fill == 1u && (byte < 2u || byte > 62u)) {
    fill = 0u;
    return;
  }
  frame[fill] = byte;
  fill += 1u;
  if (fill < 2u || fill < frame[1] + 2u) {
    return;
  }
  uint8_t length = frame[1];
  fill = 0u;
  uint8_t crc = 0u;
  for (uint8_t index = 2u; index < length + 1u; index += 1u) {
    crc = crc8_dvb_s2(crc, frame[index]);
  }
  if (crc != frame[length + 1u] || frame[2] != CRSF_TYPE_RC_CHANNELS || length != CRSF_RC_PAYLOAD + 2u) {
    return;
  }
  const uint8_t *payload = &frame[3];
  for (unsigned channel = 0; channel < 5u; channel += 1u) {
    unsigned bit = channel * 11u;
    uint32_t window = (uint32_t)payload[bit / 8u] | (uint32_t)payload[bit / 8u + 1u] << 8 |
                      (uint32_t)payload[bit / 8u + 2u] << 16;
    link.channel[channel] = (int16_t)((window >> (bit % 8u)) & 0x7FFu);
  }
  link.received_at = millis;
  link.seen = true;
}

/* A byte arrives every 24 microseconds at 420 kbaud, so reception is interrupt driven. */
void USART2_IRQHandler(void) {
  uint32_t status = USART2->SR;
  if (status & (USART_SR_RXNE | USART_SR_ORE)) {
    crsf_byte((uint8_t)USART2->DR);
  }
}

static link_t link_snapshot(void) {
  __asm volatile("cpsid i");
  link_t copy = link;
  __asm volatile("cpsie i");
  return copy;
}

static int32_t clamp(int32_t value, int32_t low, int32_t high) {
  return value < low ? low : value > high ? high : value;
}

/* A stick channel as -1000..1000 about its centre. */
static int32_t stick(int16_t raw) {
  return clamp(((int32_t)raw - CRSF_MID) * 1000 / (CRSF_MAX - CRSF_MID), -1000, 1000);
}

int main(void) {
  static const int32_t kp[AXES] = KP_Q8;
  static const int32_t ki[AXES] = KI_Q8;
  static const int32_t stopped[MOTORS] = {0, 0, 0, 0};
  int32_t integral[AXES] = {0, 0, 0};
  bool armed = false;
  bool cell_ok = true;

  clock_init();
  pin_write(PIN_LED0, true);
  pin_mode(PIN_LED0, 1u);
  motors_init();
  motors_write(stopped);
  adc_init();
  serial_init();
  bool gyro_ok = gyro_init();

  for (;;) {
    if (!tick) {
      continue;
    }
    tick = false;

    link_t sticks = link_snapshot();
    bool linked = sticks.seen && millis - sticks.received_at < LINK_TIMEOUT_MS;
    int32_t throttle = clamp(((int32_t)sticks.channel[2] - CRSF_MIN) * 1000 / (CRSF_MAX - CRSF_MIN), 0, 1000);
    bool arm_switch = sticks.channel[4] > CRSF_MID;
    if (millis % 100u == 0u) {
      cell_ok = cell_millivolts() >= CELL_CUTOFF_MV;
    }

    /* Arm only from a low throttle; drop out on the switch, a lost link, a dead gyro or a flat cell. */
    if (!gyro_ok || !linked || !arm_switch || !cell_ok) {
      armed = false;
    } else if (!armed && throttle < 50) {
      armed = true;
    }

    /* LED: solid when armed, 1 Hz when ready, 8 Hz when the gyro did not answer. */
    uint32_t period = gyro_ok ? 1000u : 125u;
    pin_write(PIN_LED0, !(armed || millis % period < period / 2u));

    if (!armed) {
      integral[ROLL] = integral[PITCH] = integral[YAW] = 0;
      motors_write(stopped);
      continue;
    }

    /* Sticks: roll right and pitch forward are positive; yaw right turns the nose right, a negative yaw rate. */
    int32_t setpoint[AXES] = {
      stick(sticks.channel[0]) * MAX_RATE_DPS / 1000,
      stick(sticks.channel[1]) * MAX_RATE_DPS / 1000,
      -stick(sticks.channel[3]) * MAX_RATE_DPS / 1000,
    };
    int32_t rate[AXES];
    int32_t demand[AXES];
    gyro_rates(rate);
    for (int axis = 0; axis < AXES; axis += 1) {
      int32_t error = setpoint[axis] - rate[axis];
      /* Hold the integrators at idle throttle so the airframe does not wind up on the ground. */
      if (throttle > 50) {
        integral[axis] = clamp(integral[axis] + error * ki[axis] / (int32_t)LOOP_HZ, -INTEGRAL_LIMIT * 256, INTEGRAL_LIMIT * 256);
      }
      demand[axis] = (error * kp[axis] + integral[axis]) / 256;
    }

    int32_t duty[MOTORS];
    int32_t base = throttle * PWM_TOP / 1000;
    for (int motor = 0; motor < MOTORS; motor += 1) {
      int32_t mixed = base;
      for (int axis = 0; axis < AXES; axis += 1) {
        mixed += mixer[motor][axis] * demand[axis];
      }
      /* Keep every propeller turning in flight so the loop always has authority. */
      duty[motor] = clamp(mixed, PWM_TOP / 20, PWM_TOP);
    }
    motors_write(duty);
  }
}
