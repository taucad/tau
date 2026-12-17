/*
 * The STM32F411 registers this firmware touches, by the offsets in the reference manual
 * (RM0383). Written out here so the firmware builds with nothing but a C compiler.
 */
#ifndef WREN85_STM32F411_H
#define WREN85_STM32F411_H

#include <stdint.h>

#define REG32(address) (*(volatile uint32_t *)(address))

typedef struct {
  volatile uint32_t MODER, OTYPER, OSPEEDR, PUPDR, IDR, ODR, BSRR, LCKR, AFR[2];
} gpio_t;

typedef struct {
  volatile uint32_t CR1, CR2, SMCR, DIER, SR, EGR, CCMR1, CCMR2, CCER, CNT, PSC, ARR, RCR, CCR1, CCR2, CCR3, CCR4;
} timer_t;

typedef struct {
  volatile uint32_t CR1, CR2, SR, DR;
} spi_t;

typedef struct {
  volatile uint32_t SR, DR, BRR, CR1, CR2, CR3;
} usart_t;

typedef struct {
  volatile uint32_t SR, CR1, CR2, SMPR1, SMPR2, JOFR[4], HTR, LTR, SQR1, SQR2, SQR3, JSQR, JDR[4], DR;
} adc_t;

#define GPIOA ((gpio_t *)0x40020000u)
#define GPIOB ((gpio_t *)0x40020400u)
#define GPIOC ((gpio_t *)0x40020800u)
#define TIM3 ((timer_t *)0x40000400u)
#define TIM4 ((timer_t *)0x40000800u)
#define USART2 ((usart_t *)0x40004400u)
#define ADC1 ((adc_t *)0x40012000u)
#define SPI1 ((spi_t *)0x40013000u)

#define RCC_CR REG32(0x40023800u)
#define RCC_PLLCFGR REG32(0x40023804u)
#define RCC_CFGR REG32(0x40023808u)
#define RCC_AHB1ENR REG32(0x40023830u)
#define RCC_APB1ENR REG32(0x40023840u)
#define RCC_APB2ENR REG32(0x40023844u)
#define FLASH_ACR REG32(0x40023C00u)
#define ADC_CCR REG32(0x40012304u)
#define NVIC_ISER1 REG32(0xE000E104u)
#define SYST_CSR REG32(0xE000E010u)
#define SYST_RVR REG32(0xE000E014u)
#define SYST_CVR REG32(0xE000E018u)

#define RCC_CR_HSEON (1u << 16)
#define RCC_CR_HSERDY (1u << 17)
#define RCC_CR_PLLON (1u << 24)
#define RCC_CR_PLLRDY (1u << 25)
#define RCC_PLLCFGR_SRC_HSE (1u << 22)
#define RCC_CFGR_SW_PLL 2u
#define RCC_CFGR_SWS_PLL (2u << 2)
#define RCC_CFGR_PPRE1_DIV2 (4u << 10)

#define RCC_AHB1ENR_GPIOA (1u << 0)
#define RCC_AHB1ENR_GPIOB (1u << 1)
#define RCC_AHB1ENR_GPIOC (1u << 2)
#define RCC_APB1ENR_TIM3 (1u << 1)
#define RCC_APB1ENR_TIM4 (1u << 2)
#define RCC_APB1ENR_USART2 (1u << 17)
#define RCC_APB2ENR_ADC1 (1u << 8)
#define RCC_APB2ENR_SPI1 (1u << 12)

/* Position of USART2 in the interrupt table (RM0383, table 37). */
#define USART2_IRQ 38u

#define SPI_SR_RXNE (1u << 0)
#define SPI_SR_TXE (1u << 1)
#define USART_SR_RXNE (1u << 5)
#define USART_SR_ORE (1u << 3)
#define ADC_SR_EOC (1u << 1)

#endif
