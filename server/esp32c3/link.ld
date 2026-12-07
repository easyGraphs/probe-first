/* Memory layout matching the emulated ESP32-C3: program in flash, variables in RAM. */
MEMORY
{
  FLASH (rx) : ORIGIN = 0x42000000, LENGTH = 1M
  RAM  (rw)  : ORIGIN = 0x3FC80000, LENGTH = 384K
}

ENTRY(_start)

SECTIONS
{
  .text :
  {
    KEEP(*(.start))
    *(.text .text.*)
    *(.rodata .rodata.* .srodata .srodata.*)
    . = ALIGN(4);
    __init_array_start = .;
    KEEP(*(SORT(.init_array.*)))
    KEEP(*(.init_array))
    __init_array_end = .;
    . = ALIGN(4);
  } > FLASH

  .data :
  {
    __data_start = .;
    *(.data .data.* .sdata .sdata.*)
    . = ALIGN(4);
    __data_end = .;
  } > RAM AT > FLASH
  __data_load = LOADADDR(.data);

  .bss (NOLOAD) :
  {
    __bss_start = .;
    *(.bss .bss.* .sbss .sbss.* COMMON)
    . = ALIGN(4);
    __bss_end = .;
  } > RAM

  __stack_top = ORIGIN(RAM) + LENGTH(RAM);

  /DISCARD/ : { *(.eh_frame*) *(.comment) *(.riscv.attributes) *(.note*) }
}
