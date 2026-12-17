/*
 * Wren 85 flight controller: MCU pin assignment for the firmware.
 *
 * One row per signal net on the board. The table is the firmware's copy of
 * ../electronics/pin-map.ts, the table the schematic takes its nets from;
 * libs/tau-examples/src/wren-85-pin-map.test.ts fails when the two differ.
 *
 *   X(net, port, pin, alternate function, role)
 *
 * The alternate function is the STM32F411xC/xE datasheet's AF number
 * (DS10314, table 9); AF_NONE marks plain GPIO and analogue pins.
 */
#ifndef WREN85_PINS_H
#define WREN85_PINS_H

#include "stm32f411.h"

#define AF_NONE 0xFFu

#define WREN85_PINS(X)                                                \
  X(GYRO_CS,   A,  4, AF_NONE, "SPI1 chip select, ICM-42688-P")       \
  X(GYRO_SCK,  A,  5, 5,       "SPI1 SCK")                            \
  X(GYRO_SDO,  A,  6, 5,       "SPI1 MISO")                           \
  X(GYRO_SDI,  A,  7, 5,       "SPI1 MOSI")                           \
  X(GYRO_INT,  B, 10, AF_NONE, "Gyro data-ready, EXTI10")             \
  X(RX_NSS,    B, 12, AF_NONE, "SPI2 chip select, SX1281")            \
  X(RX_SCK,    B, 13, 5,       "SPI2 SCK")                            \
  X(RX_MISO,   B, 14, 5,       "SPI2 MISO")                           \
  X(RX_MOSI,   B, 15, 5,       "SPI2 MOSI")                           \
  X(RX_DIO1,   A,  8, AF_NONE, "SX1281 interrupt, EXTI8")             \
  X(RX_NRESET, A,  9, AF_NONE, "SX1281 reset")                        \
  X(RX_BUSY,   A, 10, AF_NONE, "SX1281 busy")                         \
  X(USB_DM,    A, 11, 10,      "USB FS D-")                           \
  X(USB_DP,    A, 12, 10,      "USB FS D+")                           \
  X(MOTOR1,    B,  7, 2,       "TIM4_CH2, rear-right")                \
  X(MOTOR2,    B,  0, 2,       "TIM3_CH3, front-right")               \
  X(MOTOR3,    B,  6, 2,       "TIM4_CH1, rear-left")                 \
  X(MOTOR4,    B,  1, 2,       "TIM3_CH4, front-left")                \
  X(SWDIO,     A, 13, 0,       "SWD data")                            \
  X(SWCLK,     A, 14, 0,       "SWD clock")                           \
  X(UART2_TX,  A,  2, 7,       "USART2 TX pad")                       \
  X(UART2_RX,  A,  3, 7,       "USART2 RX pad")                       \
  X(LED0,      C, 13, AF_NONE, "Status LED, active low")              \
  X(VBAT_ADC,  A,  0, AF_NONE, "ADC1_IN0, cell voltage / 2")

/* PIN_<net> is that net's GPIO block, bit number and alternate function. */
typedef struct {
  gpio_t *port;
  uint8_t pin;
  uint8_t af;
} pin_t;

#define WREN85_PIN_DEFINE(net, block, bit, function, role) \
  __attribute__((unused)) static const pin_t PIN_##net = {GPIO##block, (bit), (function)};
WREN85_PINS(WREN85_PIN_DEFINE)
#undef WREN85_PIN_DEFINE

/*
 * Motor outputs in Betaflight order with props in, the order ../lib/params.ts builds the
 * airframe in: 1 rear-right CW, 2 front-right CCW, 3 rear-left CCW, 4 front-left CW.
 * Each is a low-side MOSFET gate: a high level runs the motor.
 *
 *   motor   net      pin   timer channel
 *   1       MOTOR1   PB7   TIM4_CH2
 *   2       MOTOR2   PB0   TIM3_CH3
 *   3       MOTOR3   PB6   TIM4_CH1
 *   4       MOTOR4   PB1   TIM3_CH4
 */

#endif
