/*
 * Betaflight board config for the Wren 85 flight controller (board.tsx).
 *
 * The pins are Betaflight's BETAFPVF4SX1280 config, pin for pin: an F411 whoop board with an
 * on-board SPI ExpressLRS radio. This file differs from it only where the Wren board does:
 *   - an ICM-42688-P gyro on SPI1 (the stock config carries other gyro drivers);
 *   - brushed motors on four low-side MOSFETs, so the motor protocol defaults to BRUSHED;
 *   - no bind button (PB2 is BOOT1, pulled low), no flash, no OSD, no beeper, no current sense:
 *     bind with a binding phrase instead.
 * electronics/pin-map.ts is the schematic's copy of these pins; src/wren-85-pin-map.test.ts in
 * the examples library fails when the two differ. firmware/build.sh builds it.
 *
 * Betaflight is GPL-3.0-or-later; this config is a derivative of BETAFPVF4SX1280's config.h.
 */

#pragma once

#define FC_TARGET_MCU     STM32F411

#define BOARD_NAME        WREN85
// Not a registered manufacturer: a home-built board.
#define MANUFACTURER_ID   DIY_

#define USE_GYRO
#define USE_ACC
#define USE_GYRO_SPI_ICM42688P
#define USE_ACC_SPI_ICM42688P

#define USE_RX_SPI
#define USE_RX_EXPRESSLRS
#define USE_RX_SX1280
#define RX_CHANNELS_AETR
#define RX_SPI_DEFAULT_PROTOCOL         RX_SPI_EXPRESSLRS
#define DEFAULT_RX_FEATURE              FEATURE_RX_SPI
#define RX_EXPRESSLRS_TIMER_INSTANCE    TIM5
#define RX_SPI_INSTANCE                 SPI3
#define RX_SPI_LED_INVERTED

#define MOTOR1_PIN           PB8
#define MOTOR2_PIN           PA0
#define MOTOR3_PIN           PB10
#define MOTOR4_PIN           PB7
#define UART2_TX_PIN         PA2
#define UART2_RX_PIN         PA3
#define LED0_PIN             PC14
#define SPI1_SCK_PIN         PA5
#define SPI3_SCK_PIN         PB3
#define SPI1_SDI_PIN         PA6
#define SPI3_SDI_PIN         PB4
#define SPI1_SDO_PIN         PA7
#define SPI3_SDO_PIN         PB5
#define ADC_VBAT_PIN         PA1
#define RX_SPI_CS_PIN        PA15
#define RX_SPI_EXTI_PIN      PC13
#define RX_SPI_LED_PIN       PC15
#define RX_SPI_EXPRESSLRS_RESET_PIN PB9
#define RX_SPI_EXPRESSLRS_BUSY_PIN  PA13
#define GYRO_1_EXTI_PIN      PB6
#define GYRO_1_CS_PIN        PA4

#define TIMER_PIN_MAPPING \
    TIMER_PIN_MAP( 0, PB8 , 1,  0) \
    TIMER_PIN_MAP( 1, PA0 , 1,  0) \
    TIMER_PIN_MAP( 2, PB10, 1,  0) \
    TIMER_PIN_MAP( 3, PB7 , 1,  0)

#define ADC1_DMA_OPT        0

#define SYSTEM_HSE_MHZ 8
#define GYRO_1_SPI_INSTANCE SPI1
// U2's pin 1 is at top left with the nose to the right, so the sensor axes are the airframe's.
#define GYRO_1_ALIGN CW0_DEG

// 1S brushed: 16 kHz PWM, continuous update and a 7 % idle follow from the protocol.
#define DEFAULT_MOTOR_PROTOCOL MOTOR_PROTOCOL_BRUSHED
// VBAT reaches PA1 through 10 kΩ over 1 kΩ (R4, R5): Betaflight's default scale of 110.
#define DEFAULT_VOLTAGE_METER_SOURCE VOLTAGE_METER_ADC
#define DEFAULT_CURRENT_METER_SOURCE CURRENT_METER_NONE
