//! The local side of a port-forward: a listener bound to `127.0.0.1` or `::1` and nothing else.
//! The port must really be free. On Windows the socket is opened exclusive (`SO_EXCLUSIVEADDRUSE`),
//! so a program that already listens on the port, on this address or on all of them, makes the bind
//! fail instead of being shadowed by, or shadowing, it. Windows lets a specific address be bound next
//! to a wildcard one that is already listening, so a throwaway exclusive bind on the wildcard
//! address of the same port comes first: anything already on that port makes it fail.
//!
//! On Unix the listener has `SO_REUSEADDR`, as `kubectl port-forward` and every server has it. Without
//! it the connections the listener accepted (which inherit the option) leave sockets in `TIME_WAIT`
//! that keep the port for about a minute after the session ends, and the same port could not be
//! asked for again. With it, Linux still refuses a second listener on a port that has one, on this
//! address or on all of them. macOS (BSD) lets a specific address be bound next to a wildcard
//! listener when the option is set, so there too a throwaway wildcard bind comes first, as on Windows.
use crate::port_forward::Loopback;
use std::net::SocketAddr;
use tokio::net::{TcpListener, TcpSocket};

const BACKLOG: u32 = 128;

/// Words for a bind that failed, from the error kind and the system error: never the library text.
pub(crate) fn describe_bind(error: &std::io::Error, address: Loopback, port: u16) -> String {
    let place = format!("{}:{port}", address.text());
    match error.kind() {
        std::io::ErrorKind::AddrInUse => format!(
            "A porta {place} já está em uso por outro programa. Escolha outra porta ou deixe o DimKube escolher uma livre."
        ),
        std::io::ErrorKind::AddrNotAvailable => format!(
            "O endereço {} não está disponível nesta máquina.",
            address.text()
        ),
        // Windows: a port held by another program (the socket is exclusive), or reserved by the
        // system (Hyper-V and WinNAT reserve ranges) is reported as access denied. Unix: a port
        // below 1024 without privileges.
        std::io::ErrorKind::PermissionDenied if cfg!(windows) => format!(
            "A porta {place} está em uso ou reservada pelo sistema (no Windows, o Hyper-V e o WinNAT reservam faixas de portas). Escolha outra porta."
        ),
        std::io::ErrorKind::PermissionDenied => format!(
            "Sem permissão para abrir a porta {place}: portas abaixo de 1024 costumam exigir privilégios. Escolha uma porta maior."
        ),
        _ => format!("Não foi possível abrir a porta {place}."),
    }
}

#[cfg(windows)]
fn exclusive(socket: &TcpSocket) -> std::io::Result<()> {
    use std::os::windows::io::AsRawSocket;
    use windows_sys::Win32::Networking::WinSock::{
        SO_EXCLUSIVEADDRUSE, SOCKET, SOCKET_ERROR, SOL_SOCKET, setsockopt,
    };
    let on: i32 = 1;
    // SAFETY: the handle is the open socket owned by `socket`, and the option is a 4-byte flag.
    let status = unsafe {
        setsockopt(
            socket.as_raw_socket() as SOCKET,
            SOL_SOCKET,
            SO_EXCLUSIVEADDRUSE,
            std::ptr::from_ref(&on).cast(),
            std::mem::size_of::<i32>() as i32,
        )
    };
    if status == SOCKET_ERROR {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn exclusive(socket: &TcpSocket) -> std::io::Result<()> {
    socket.set_reuseaddr(true)
}

/// Windows and macOS: whether the port is taken on any address, found by binding the wildcard address
/// for a moment (nothing is sent to whoever holds the port).
#[cfg(any(windows, target_os = "macos"))]
fn taken_on_any_address(address: Loopback, port: u16) -> Result<(), std::io::Error> {
    let (socket, wildcard) = match address {
        Loopback::V4 => (TcpSocket::new_v4()?, std::net::Ipv4Addr::UNSPECIFIED.into()),
        Loopback::V6 => (TcpSocket::new_v6()?, std::net::Ipv6Addr::UNSPECIFIED.into()),
    };
    exclusive(&socket)?;
    socket.bind(SocketAddr::new(wildcard, port))
}

#[cfg(not(any(windows, target_os = "macos")))]
fn taken_on_any_address(_: Loopback, _: u16) -> Result<(), std::io::Error> {
    Ok(())
}

/// Binds `address:port` (`0` picks a free port) and listens. Anything but a loopback address cannot
/// be asked for: the type has no other value.
pub(crate) fn bind_loopback(address: Loopback, port: u16) -> Result<TcpListener, String> {
    if port != 0 {
        taken_on_any_address(address, port)
            .map_err(|error| describe_bind(&error, address, port))?;
    }
    let socket = match address {
        Loopback::V4 => TcpSocket::new_v4(),
        Loopback::V6 => TcpSocket::new_v6(),
    }
    .map_err(|error| describe_bind(&error, address, port))?;
    exclusive(&socket).map_err(|_| "Não foi possível preparar a porta local.".to_string())?;
    socket
        .bind(SocketAddr::new(address.ip(), port))
        .map_err(|error| describe_bind(&error, address, port))?;
    socket
        .listen(BACKLOG)
        .map_err(|error| describe_bind(&error, address, port))
}
