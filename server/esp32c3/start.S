# Reset entry: set the stack pointer and hand over to C.
    .section .start, "ax"
    .globl _start
_start:
    la sp, __stack_top
    call _start_c
1:  j 1b
