//! The Bluetooth side: when the board can be found, the one service, and the way of a frame there and back. It decides nothing.
//! There is no pairing by the system, since the link has a key of its own.

use bt_hci::cmd::le::{LeConnUpdate, LeReadLocalSupportedFeatures};
use bt_hci::controller::{ControllerCmdAsync, ControllerCmdSync};
use embassy_futures::join::join;
use embassy_futures::select::select3;
use embassy_time::{Duration, Instant, Timer};
use heapless::Vec;
use rev_zero_link::board::{FROM_BOARD, SERVICE, TO_BOARD};
use rev_zero_link::frame::{self, LONGEST, VERSION};
use trouble_host::prelude::*;

use crate::control::{MAY_BE_FOUND, SAID, SEND, Said, is_linked};

/// What stands on the board. The app knows it by its service and by its key.
const NAME: &str = "Rev0 Pico W";

#[gatt_server]
struct Server {
    link: LinkService,
}

#[gatt_service(uuid = SERVICE)]
struct LinkService {
    #[characteristic(uuid = TO_BOARD, write, write_without_response)]
    to_board: Vec<u8, LONGEST>,
    #[characteristic(uuid = FROM_BOARD, notify)]
    from_board: Vec<u8, LONGEST>,
}

/// Who has not linked after so long makes room for somebody else.
const PATIENCE: Duration = Duration::from_secs(10);

type Link<'a, 'b> = GattConnection<'a, 'b, DefaultPacketPool>;

/// `own` is the radio's own address, low byte first.
pub async fn serve<C>(controller: C, own: [u8; 6]) -> !
where
    C: Controller + ControllerCmdAsync<LeConnUpdate> + ControllerCmdSync<LeReadLocalSupportedFeatures>,
{
    // A fixed address of the random kind has two ones at its top. The link's version is in it, because a phone remembers the
    // services of an address.
    let address = [own[0], own[1], own[2], own[3], own[4], 0xC0 | VERSION];
    let mut resources: HostResources<DefaultPacketPool, 1, 2> = HostResources::new();
    let stack = trouble_host::new(controller, &mut resources)
        .set_random_address(Address::random(address))
        .build();
    let mut runner = stack.runner();
    let mut peripheral = stack.peripheral();
    let config = PeripheralConfig {
        name: NAME,
        appearance: &appearance::UNKNOWN,
    };
    let server = Server::new_with_config(GapConfig::Peripheral(config)).unwrap();

    let work = async {
        let _ = runner.run().await;
        panic!("the Bluetooth host stopped");
    };
    let links = async {
        loop {
            SAID.send(Said::Alone).await;
            MAY_BE_FOUND.wait().await;
            let Ok(link) = found(&mut peripheral, &server).await else {
                panic!("nobody can find the board")
            };
            // The end of the link ends all three.
            select3(
                hear(&server, &link),
                speak(&server, &link),
                watch(&stack, &server, &link),
            )
            .await;
            SAID.send(Said::Gone).await;
        }
    };
    join(work, links).await;
    unreachable!()
}

async fn found<'a, 'b, C: Controller>(
    peripheral: &mut Peripheral<'a, C, DefaultPacketPool>,
    server: &'b Server<'a>,
) -> Result<Link<'a, 'b>, BleHostError<C::Error>> {
    // Apple asks for the service in the first packet. The name does not fit beside it.
    let (mut first, mut second) = ([0; 31], [0; 31]);
    let service = [
        AdStructure::Flags(LE_GENERAL_DISCOVERABLE | BR_EDR_NOT_SUPPORTED),
        AdStructure::CompleteServiceUuids128(&[SERVICE.to_le_bytes()]),
    ];
    let first_length = AdStructure::encode_slice(&service, &mut first)?;
    let second_length = AdStructure::encode_slice(&[AdStructure::CompleteLocalName(NAME.as_bytes())], &mut second)?;
    let often = AdvertisementParameters {
        interval_min: Duration::from_millis(20),
        interval_max: Duration::from_millis(20),
        ..Default::default()
    };
    let data = Advertisement::ConnectableScannableUndirected {
        adv_data: &first[..first_length],
        scan_data: &second[..second_length],
    };
    Ok(peripheral
        .advertise(&often, data)
        .await?
        .accept()
        .await?
        .with_attribute_server(server)?)
}

async fn hear(server: &Server<'_>, link: &Link<'_, '_>) {
    loop {
        let event = match link.next().await {
            GattConnectionEvent::Disconnected { .. } => return,
            GattConnectionEvent::Gatt { event } => event,
            _ => continue,
        };
        let mut is_too_long = false;
        if let GattEvent::Write(write) = &event
            && write.handle() == server.link.to_board.handle
        {
            match write.with_data(|_, bytes| Vec::from_slice(bytes)) {
                Ok(bytes) => SAID.send(Said::Frame(bytes)).await,
                Err(_) => is_too_long = true,
            }
        }
        let answer = if is_too_long {
            event.reject(AttErrorCode::INVALID_ATTRIBUTE_VALUE_LENGTH)
        } else {
            event.accept()
        };
        if let Ok(answer) = answer {
            answer.send().await;
        }
    }
}

async fn speak(server: &Server<'_>, link: &Link<'_, '_>) {
    loop {
        let packet = SEND.wait().await;
        // One that does not go is as one that was lost.
        let _ = server.link.from_board.notify_raw(link, packet.bytes(), false).await;
    }
}

/// Says when somebody listens, asks for a quick link, and sends away who does not link or listens no more.
async fn watch<C>(stack: &Stack<'_, C, DefaultPacketPool>, server: &Server<'_>, link: &Link<'_, '_>)
where
    C: Controller + ControllerCmdAsync<LeConnUpdate> + ControllerCmdSync<LeReadLocalSupportedFeatures>,
{
    let until = Instant::now() + PATIENCE;
    let mut has_said = false;
    loop {
        Timer::after_millis(20).await;
        let listens = server.link.from_board.should_notify(link);
        if listens && !has_said && frame::is_wide_enough((link.raw().att_mtu() as usize).saturating_sub(3)) {
            has_said = true;
            SAID.send(Said::Connected).await;
            // The answer to a tick has to come before the next tick. These are the quickest numbers that an iPad takes
            // (Accessory Design Guidelines R32, 57.6). When it refuses them the link stays as it is.
            let quick = RequestedConnParams {
                min_connection_interval: Duration::from_millis(15),
                max_connection_interval: Duration::from_millis(15),
                supervision_timeout: Duration::from_secs(6),
                ..Default::default()
            };
            let _ = link.raw().update_connection_params(stack, &quick).await;
        }
        if (has_said && !listens) || (!is_linked() && Instant::now() > until) {
            link.raw().disconnect();
        }
    }
}
