/* Reset path and vector table for the STM32F411: copy .data, clear .bss, call main. */
#include <stddef.h>
#include <stdint.h>

#include "stm32f411.h"

extern uint32_t _sidata, _sdata, _edata, _sbss, _ebss, _estack;
int main(void);
void SysTick_Handler(void);
void USART2_IRQHandler(void);

void *memcpy(void *into, const void *from, size_t count) {
  uint8_t *out = into;
  const uint8_t *in = from;
  while (count--) {
    *out++ = *in++;
  }
  return into;
}

void *memset(void *into, int value, size_t count) {
  uint8_t *out = into;
  while (count--) {
    *out++ = (uint8_t)value;
  }
  return into;
}

void Reset_Handler(void) {
  memcpy(&_sdata, &_sidata, (size_t)((uint8_t *)&_edata - (uint8_t *)&_sdata));
  memset(&_sbss, 0, (size_t)((uint8_t *)&_ebss - (uint8_t *)&_sbss));
  main();
  for (;;) {
  }
}

/*
 * Any fault or unexpected interrupt parks here with both PWM timers' outputs disabled, which
 * leaves each MOSFET gate to its pull-down: the motors stop.
 */
void Default_Handler(void) {
  TIM3->CCER = 0u;
  TIM4->CCER = 0u;
  for (;;) {
  }
}

/* The sixteen Cortex-M4 system vectors, then the peripheral interrupts up to USART2, the one this firmware takes. */
__attribute__((section(".isr_vector"), used)) static void (*const vectors[16u + USART2_IRQ + 1u])(void) = {
  [0] = (void (*)(void))(uintptr_t)&_estack,
  [1] = Reset_Handler,
  [2] = Default_Handler, /* NMI */
  [3] = Default_Handler, /* HardFault */
  [4] = Default_Handler, /* MemManage */
  [5] = Default_Handler, /* BusFault */
  [6] = Default_Handler, /* UsageFault */
  [11] = Default_Handler, /* SVCall */
  [12] = Default_Handler, /* DebugMon */
  [14] = Default_Handler, /* PendSV */
  [15] = SysTick_Handler,
  [16 ... 16u + USART2_IRQ - 1u] = Default_Handler,
  [16u + USART2_IRQ] = USART2_IRQHandler,
};
