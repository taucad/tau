/**
 * MCU signal assignment: the one table the schematic takes its signal nets from.
 *
 * The pins are Betaflight's `BETAFPVF4SX1280` unified target, pin for pin: a shipping 1S F411
 * board with an on-board SPI ExpressLRS radio, whose motor, gyro and radio pins are also the
 * ones NewBeeDrone's brushed BeeBrain V2 ELRS flies on. Copying a flown pin map means the
 * Betaflight build in `firmware/betaflight/` differs from that target only in the gyro driver,
 * the brushed motor defaults and the absent bind button, flash, OSD and beeper.
 * `firmware/betaflight/config.h` is the firmware's copy of this table;
 * `src/wren-85-pin-map.test.ts` in the examples library fails when the two differ.
 *
 * Betaflight motor order with props in: 1 rear-right, 2 front-right, 3 rear-left, 4 front-left.
 */
export const mcuSignals = [
  {
    pin: 'PA4',
    net: 'GYRO_CS',
    side: 'right',
    role: 'SPI1 chip select, ICM-42688-P',
    betaflight: 'GYRO_1_CS_PIN',
  },
  {
    pin: 'PA5',
    net: 'GYRO_SCK',
    side: 'right',
    role: 'SPI1 SCK',
    betaflight: 'SPI1_SCK_PIN',
  },
  {
    pin: 'PA6',
    net: 'GYRO_SDO',
    side: 'right',
    role: 'SPI1 MISO',
    betaflight: 'SPI1_SDI_PIN',
  },
  {
    pin: 'PA7',
    net: 'GYRO_SDI',
    side: 'right',
    role: 'SPI1 MOSI',
    betaflight: 'SPI1_SDO_PIN',
  },
  {
    pin: 'PB6',
    net: 'GYRO_INT',
    side: 'right',
    role: 'Gyro data-ready',
    betaflight: 'GYRO_1_EXTI_PIN',
  },
  {
    pin: 'PA15',
    net: 'RX_NSS',
    side: 'right',
    role: 'SPI3 chip select, SX1280',
    betaflight: 'RX_SPI_CS_PIN',
  },
  {
    pin: 'PB3',
    net: 'RX_SCK',
    side: 'right',
    role: 'SPI3 SCK',
    betaflight: 'SPI3_SCK_PIN',
  },
  {
    pin: 'PB4',
    net: 'RX_MISO',
    side: 'right',
    role: 'SPI3 MISO',
    betaflight: 'SPI3_SDI_PIN',
  },
  {
    pin: 'PB5',
    net: 'RX_MOSI',
    side: 'right',
    role: 'SPI3 MOSI',
    betaflight: 'SPI3_SDO_PIN',
  },
  {
    pin: 'PC13',
    net: 'RX_DIO1',
    side: 'right',
    role: 'SX1280 interrupt',
    betaflight: 'RX_SPI_EXTI_PIN',
  },
  {
    pin: 'PA13',
    net: 'RX_BUSY',
    side: 'right',
    role: 'SX1280 busy (the SWDIO pin: no SWD on this board)',
    betaflight: 'RX_SPI_EXPRESSLRS_BUSY_PIN',
  },
  {
    pin: 'PB9',
    net: 'RX_NRESET',
    side: 'right',
    role: 'SX1280 reset',
    betaflight: 'RX_SPI_EXPRESSLRS_RESET_PIN',
  },
  { pin: 'PA11', net: 'USB_DM', side: 'right', role: 'USB FS D-' },
  { pin: 'PA12', net: 'USB_DP', side: 'right', role: 'USB FS D+' },
  {
    pin: 'PB8',
    net: 'MOTOR1',
    side: 'right',
    role: 'TIM4_CH3, rear-right',
    betaflight: 'MOTOR1_PIN',
  },
  {
    pin: 'PA0',
    net: 'MOTOR2',
    side: 'right',
    role: 'TIM2_CH1, front-right',
    betaflight: 'MOTOR2_PIN',
  },
  {
    pin: 'PB10',
    net: 'MOTOR3',
    side: 'right',
    role: 'TIM2_CH3, rear-left',
    betaflight: 'MOTOR3_PIN',
  },
  {
    pin: 'PB7',
    net: 'MOTOR4',
    side: 'right',
    role: 'TIM4_CH2, front-left',
    betaflight: 'MOTOR4_PIN',
  },
  {
    pin: 'PA2',
    net: 'UART2_TX',
    side: 'right',
    role: 'USART2 TX pad',
    betaflight: 'UART2_TX_PIN',
  },
  {
    pin: 'PA3',
    net: 'UART2_RX',
    side: 'right',
    role: 'USART2 RX pad',
    betaflight: 'UART2_RX_PIN',
  },
  {
    pin: 'PC14',
    net: 'LED0',
    side: 'left',
    role: 'Status LED, active low',
    betaflight: 'LED0_PIN',
  },
  {
    pin: 'PC15',
    net: 'RX_LED',
    side: 'left',
    role: 'Receiver link LED, active low',
    betaflight: 'RX_SPI_LED_PIN',
  },
  {
    pin: 'PA1',
    net: 'VBAT_ADC',
    side: 'left',
    role: 'ADC1_IN1, cell voltage through 10k over 1k',
    betaflight: 'ADC_VBAT_PIN',
  },
] as const;
