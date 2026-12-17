# Wren 85 firmware. Builds with GNU Arm Embedded, or with clang and lld:
#   make
#   make CC="clang --target=thumbv7em-none-eabi" LD=ld.lld
CC ?= arm-none-eabi-gcc
LD ?= arm-none-eabi-ld
CFLAGS := -mcpu=cortex-m4 -mthumb -mfloat-abi=soft -ffreestanding -nostdlib -Os -std=c11 -Wall -Wextra -Werror

wren85.elf: main.o startup.o stm32f411ce.ld
	$(LD) -T stm32f411ce.ld -o $@ main.o startup.o

%.o: %.c pins.h stm32f411.h
	$(CC) $(CFLAGS) -c $< -o $@

clean:
	rm -f *.o wren85.elf

.PHONY: clean
