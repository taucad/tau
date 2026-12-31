//! Rev0's own firmware for the Raspberry Pi Pico W (../README.md). What a board does with a frame is decided in the link crate
//! and proved there. Here is only what carries that out.
#![no_std]
#![no_main]

mod air;
mod control;
mod flash;
mod pins;

use embassy_executor::{InterruptExecutor, Spawner};
use embassy_rp::interrupt;
use embassy_rp::interrupt::{InterruptExt, Priority};
use embassy_rp::peripherals::WATCHDOG;
use embassy_rp::watchdog::Watchdog;

/// The version of this firmware, which a board says in its offer. Raise it with every image that goes to anybody.
pub const FIRMWARE: u16 = 1;

static CONTROL: InterruptExecutor = InterruptExecutor::new();

#[interrupt]
unsafe fn SWI_IRQ_1() {
    unsafe { CONTROL.on_interrupt() }
}

#[embassy_executor::main]
async fn main(spawner: Spawner) {
    let p = embassy_rp::init(Default::default());
    let watchdog = control::start(p.WATCHDOG);
    let flash = flash::Memory::new(p.FLASH);

    // The board and its pins are above the radio's work, so nothing that the radio does can hold up a stop.
    interrupt::SWI_IRQ_1.set_priority(Priority::P2);
    CONTROL
        .start(interrupt::SWI_IRQ_1)
        .spawn(control::run(flash, watchdog).unwrap());

    #[cfg(not(feature = "wire"))]
    radio::run(
        spawner, p.PIO0, p.DMA_CH0, p.DMA_CH1, p.PIN_23, p.PIN_24, p.PIN_25, p.PIN_29,
    )
    .await;
    #[cfg(feature = "wire")]
    wire::run(spawner, p.UART0, p.PIN_0, p.PIN_1).await
}

/// The radio chip of a Pico W: its Bluetooth, and the board's light, which hangs on it. No network is named, joined or offered.
#[cfg(not(feature = "wire"))]
mod radio {
    use cyw43::{Control, Cyw43439, aligned_bytes, nvram_bytes};
    use cyw43_pio::PioSpi;
    use embassy_executor::Spawner;
    use embassy_rp::gpio::{Level, Output};
    use embassy_rp::peripherals::{DMA_CH0, DMA_CH1, PIN_23, PIN_24, PIN_25, PIN_29, PIO0};
    use embassy_rp::pio::{InterruptHandler, Pio};
    use embassy_rp::{Peri, bind_interrupts, dma};
    use embassy_time::Timer;
    use static_cell::StaticCell;
    use trouble_host::prelude::ExternalController;

    use crate::{air, control};

    bind_interrupts!(struct Irqs {
        PIO0_IRQ_0 => InterruptHandler<PIO0>;
        DMA_IRQ_0 => dma::InterruptHandler<DMA_CH0>, dma::InterruptHandler<DMA_CH1>;
    });

    type Bus = PioSpi<'static, PIO0, 0>;

    #[embassy_executor::task]
    async fn work(runner: cyw43::Runner<'static, cyw43::SpiBus<Output<'static>, Bus>, Cyw43439>) -> ! {
        runner.run().await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn run(
        spawner: Spawner,
        pio: Peri<'static, PIO0>,
        dma_a: Peri<'static, DMA_CH0>,
        dma_b: Peri<'static, DMA_CH1>,
        power: Peri<'static, PIN_23>,
        data: Peri<'static, PIN_24>,
        select: Peri<'static, PIN_25>,
        clock: Peri<'static, PIN_29>,
    ) -> ! {
        let wifi = aligned_bytes!("../radio/43439A0.bin");
        let bluetooth = aligned_bytes!("../radio/43439A0_btfw_0065.bin");
        let nvram = nvram_bytes!("../radio/nvram_rp2040.txt");
        let regulatory = include_bytes!("../radio/43439A0_clm.bin");

        let mut pio = Pio::new(pio, Irqs);
        let bus = PioSpi::new(
            &mut pio.common,
            pio.sm0,
            cyw43_pio::DEFAULT_CLOCK_DIVIDER,
            pio.irq0,
            Output::new(select, Level::High),
            data,
            clock,
            dma::Channel::new(dma_a, Irqs),
            dma::Channel::new(dma_b, Irqs),
        );
        static STATE: StaticCell<cyw43::State> = StaticCell::new();
        let state = STATE.init(cyw43::State::new());
        let power = Output::new(power, Level::Low);
        let (_network, bluetooth, mut chip, runner) =
            cyw43::new_with_bluetooth(state, power, bus, wifi, bluetooth, nvram).await;
        spawner.spawn(work(runner).unwrap());
        chip.init(regulatory, cyw43::Config::default()).await;

        let mut own = chip.address().await;
        own.reverse();
        spawner.spawn(light(chip).unwrap());
        air::serve(ExternalController::<_, 10>::new(bluetooth), own).await
    }

    /// Steady while the app is linked, slow while the board can be found, quick when it has no key and needs a new install.
    /// Each change is an answer from the radio's chip, so it also says that the radio and this loop are alive.
    #[embassy_executor::task]
    async fn light(mut chip: Control<'static>) -> ! {
        let mut on = false;
        loop {
            on = !on || control::is_linked();
            chip.gpio_set(0, on).await;
            control::alive();
            Timer::after_millis(if control::has_key() { 1000 } else { 100 }).await;
        }
    }
}

/// Stands in for the radio in the emulator: a Bluetooth controller at the other end of UART0.
#[cfg(feature = "wire")]
mod wire {
    use embassy_executor::Spawner;
    use embassy_rp::peripherals::{PIN_0, PIN_1, UART0};
    use embassy_rp::uart::{BufferedInterruptHandler, BufferedUart, Config};
    use embassy_rp::{Peri, bind_interrupts};
    use embassy_sync::blocking_mutex::raw::NoopRawMutex;
    use embassy_time::Timer;
    use static_cell::StaticCell;
    use trouble_host::prelude::ExternalController;

    use crate::{air, control};

    bind_interrupts!(struct Irqs {
        UART0_IRQ => BufferedInterruptHandler<UART0>;
    });

    #[embassy_executor::task]
    async fn light() -> ! {
        loop {
            control::alive();
            Timer::after_secs(1).await;
        }
    }

    pub async fn run(
        spawner: Spawner,
        uart: Peri<'static, UART0>,
        to: Peri<'static, PIN_0>,
        from: Peri<'static, PIN_1>,
    ) -> ! {
        spawner.spawn(light().unwrap());
        static OUT: StaticCell<[u8; 512]> = StaticCell::new();
        static IN: StaticCell<[u8; 1024]> = StaticCell::new();
        let mut config = Config::default();
        config.baudrate = 921_600;
        let uart = BufferedUart::new(uart, to, from, Irqs, OUT.init([0; 512]), IN.init([0; 1024]), config);
        let (out, into) = uart.split();
        let transport: bt_hci_serial::SerialTransport<NoopRawMutex, _, _> =
            bt_hci_serial::SerialTransport::new(into, out);
        air::serve(ExternalController::<_, 10>::new(transport), [1, 2, 3, 4, 5, 6]).await
    }
}

/// Every pin is an input again as soon as the chip starts anew, which is at once.
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    cortex_m::interrupt::disable();
    // Nothing else runs any more.
    Watchdog::new(unsafe { WATCHDOG::steal() }).trigger_reset();
    loop {
        cortex_m::asm::nop();
    }
}
