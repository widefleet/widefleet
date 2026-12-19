//! Single-use ABI. The input is a list of NUL-separated export names followed
//! by the bundled module. Only the name section is split, so JS may contain NUL.
#![cfg(target_family = "wasm")]
use std::cell::RefCell;

thread_local! {
    static INPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn graph_input(length: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|bytes| {
        bytes.resize(length, 0);
        bytes.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn graph_run(names_len: usize) -> usize {
    let input = INPUT.with_borrow_mut(std::mem::take);
    let Some((names, source)) = input.split_at_checked(names_len) else {
        return 0;
    };
    let Ok(names) = std::str::from_utf8(names) else {
        return 0;
    };
    let Some(graphs) = platform_workflow_graph::extract(source, names.split('\0')) else {
        return 0;
    };
    let length = graphs.len();
    OUTPUT.with_borrow_mut(|out| *out = graphs);
    length
}

#[unsafe(no_mangle)]
pub extern "C" fn graph_output() -> *const u8 {
    OUTPUT.with_borrow(|out| out.as_ptr())
}
