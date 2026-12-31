/* The flash of a Pico W is 2 MB. Its last three sectors are not the image's: the board's key and the two copies of the
   session's number (core/link/src/uf2.rs). */
MEMORY {
    BOOT2 : ORIGIN = 0x10000000, LENGTH = 0x100
    FLASH : ORIGIN = 0x10000100, LENGTH = 2048K - 3 * 4K - 0x100
    RAM   : ORIGIN = 0x20000000, LENGTH = 264K
}
