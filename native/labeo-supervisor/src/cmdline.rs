//! Builds a CreateProcessW command line from argv using the MSVC CRT parsing rules, so every argument reaches the
//! child exactly as given (spaces, quotes, trailing backslashes, non-ASCII). No shell is involved.

pub fn quote_arg(arg: &str, out: &mut String) {
    if !arg.is_empty() && !arg.contains([' ', '\t', '\n', '\x0b', '"']) {
        out.push_str(arg);
        return;
    }
    out.push('"');
    let mut backslashes = 0usize;
    for c in arg.chars() {
        match c {
            '\\' => backslashes += 1,
            '"' => {
                // 2n+1 backslashes then the quote: n literal backslashes and a literal quote.
                out.extend(std::iter::repeat('\\').take(backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                out.extend(std::iter::repeat('\\').take(backslashes));
                backslashes = 0;
                out.push(c);
            }
        }
    }
    // Backslashes before the closing quote must be doubled.
    out.extend(std::iter::repeat('\\').take(backslashes * 2));
    out.push('"');
}

pub fn build(exe: &str, args: &[String]) -> String {
    let mut s = String::new();
    quote_arg(exe, &mut s);
    for a in args {
        s.push(' ');
        quote_arg(a, &mut s);
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn quoting() {
        let q = |a: &str| { let mut s = String::new(); quote_arg(a, &mut s); s };
        assert_eq!(q("plain"), "plain");
        assert_eq!(q(""), "\"\"");
        assert_eq!(q("a b"), "\"a b\"");
        assert_eq!(q("C:\\dir with space\\"), "\"C:\\dir with space\\\\\"");
        assert_eq!(q("say \"hi\""), "\"say \\\"hi\\\"\"");
        assert_eq!(q("x\\\"y"), "\"x\\\\\\\"y\"");
        assert_eq!(q("ラベオ"), "ラベオ");
    }
}
