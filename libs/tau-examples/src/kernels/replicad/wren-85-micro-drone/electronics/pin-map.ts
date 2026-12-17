/**
 * MCU signal assignment: the one table the schematic takes its signal nets from.
 * `firmware/pins.h` is the firmware's copy; `src/wren-85-pin-map.test.ts` in the examples library
 * fails when the two tables differ.
 *
 * Betaflight motor order with props in: 1 rear-right, 2 front-right, 3 rear-left, 4 front-left.
 * The rear pair uses TIM4 and the front pair TIM3, each from the package side nearest its driver.
 */
export const mcuSignals = [
  {
    pin: 'PA4',
    net: 'GYRO_CS',
    side: 'right',
    role: 'SPI1 chip select, ICM-42688-P',
  },
  { pin: 'PA5', net: 'GYRO_SCK', side: 'right', role: 'SPI1 SCK' },
  { pin: 'PA6', net: 'GYRO_SDO', side: 'right', role: 'SPI1 MISO' },
  { pin: 'PA7', net: 'GYRO_SDI', side: 'right', role: 'SPI1 MOSI' },
  {
    pin: 'PB10',
    net: 'GYRO_INT',
    side: 'right',
    role: 'Gyro data-ready, EXTI10',
  },
  {
    pin: 'PB12',
    net: 'RX_NSS',
    side: 'right',
    role: 'SPI2 chip select, SX1281',
  },
  { pin: 'PB13', net: 'RX_SCK', side: 'right', role: 'SPI2 SCK' },
  { pin: 'PB14', net: 'RX_MISO', side: 'right', role: 'SPI2 MISO' },
  { pin: 'PB15', net: 'RX_MOSI', side: 'right', role: 'SPI2 MOSI' },
  {
    pin: 'PA8',
    net: 'RX_DIO1',
    side: 'right',
    role: 'SX1281 interrupt, EXTI8',
  },
  { pin: 'PA9', net: 'RX_NRESET', side: 'right', role: 'SX1281 reset' },
  { pin: 'PA10', net: 'RX_BUSY', side: 'right', role: 'SX1281 busy' },
  { pin: 'PA11', net: 'USB_DM', side: 'right', role: 'USB FS D-' },
  { pin: 'PA12', net: 'USB_DP', side: 'right', role: 'USB FS D+' },
  { pin: 'PB7', net: 'MOTOR1', side: 'right', role: 'TIM4_CH2, rear-right' },
  { pin: 'PB0', net: 'MOTOR2', side: 'right', role: 'TIM3_CH3, front-right' },
  { pin: 'PB6', net: 'MOTOR3', side: 'right', role: 'TIM4_CH1, rear-left' },
  { pin: 'PB1', net: 'MOTOR4', side: 'right', role: 'TIM3_CH4, front-left' },
  { pin: 'PA13', net: 'SWDIO', side: 'right', role: 'SWD data' },
  { pin: 'PA14', net: 'SWCLK', side: 'right', role: 'SWD clock' },
  { pin: 'PA2', net: 'UART2_TX', side: 'right', role: 'USART2 TX pad' },
  { pin: 'PA3', net: 'UART2_RX', side: 'right', role: 'USART2 RX pad' },
  { pin: 'PC13', net: 'LED0', side: 'left', role: 'Status LED, active low' },
  {
    pin: 'PA0',
    net: 'VBAT_ADC',
    side: 'left',
    role: 'ADC1_IN0, cell voltage / 2',
  },
] as const;
