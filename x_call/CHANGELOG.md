# Changelog BMW Assistance (x_call)


## 4.25.3
### Technical Improvements
- build with new sdk to fix joynr tls issues (301415144/3056702)

## v3.25.0
### Features
- [MGUTEL-15202](https://asc.bmwgroup.net/mgujira/browse/MGUTEL-15202) Textwerk-Update for XCall
### Bugfixes
### Technical Improvements

## v2.24.0
### Features
- [MGUTEL-14743](https://asc.bmwgroup.net/mgujira/browse/MGUTEL-14743) New app release with latest SDK for breaking change in 07/20
- [MGUTEL-14745](https://asc.bmwgroup.net/mgujira/browse/MGUTEL-14745) Adapt app2app start for service partner app via CCM 07/20
### Bugfixes
- [ELVIS-2811224](https://elvis.harman.com/cgi-bin/ticket?TID=ELVIS-2811224) km distance of B-Call data in CCC is not correct
- [ELVIS-2813439](https://elvis.harman.com/cgi-bin/ticket?TID=ELVIS-2813439) Automatic aCall shown as manual in CCC after starting in 2nd LC
- [ELVIS-2805809](https://elvis.harman.com/cgi-bin/ticket?TID=ELVIS-2805809) the submenu is displayed during an active call after starting by Voice
- [ELVIS-2823375](https://elvis.harman.com/cgi-bin/ticket?TID=ELVIS-2823375) No Canceled Status inside CCC if Call was ended via HMI before CRQM Number arrived
### Technical Improvements
- [MGUTEL-15048](https://asc.bmwgroup.net/mgujira/browse/MGUTEL-15048) add toggle-pu and create:review-packages scripts to all apps



## v3.23.0
### Features
### Bugfixes
- [ELVIS-2795893](https://elvis.harman.com/cgi-bin/ticket?TID=ELVIS-2795893) Automatic aCall is shown as manual aCall in CCC
- [ELVIS-2741134](https://elvis.harman.com/cgi-bin/ticket?TID=ELVIS-2741134) HU_MGU - FIT_CN_G38_MGU: failed to access BMW assistance from installed apps and communication menu
### Technical Improvements



## v3.22.0
### Features
### Bugfixes
- [ELVIS-2777108](https://elvis.harman.com/cgi-bin/ticket?TID=ELVIS-2777108) BMW Assistance Calls were grayed out throughout the LC and accordingly no calls
### Technical Improvements



## v3.21.0
### Features
### Bugfixes
- [ELVIS-2777149](https://elvis.harman.com/cgi-bin/ticket?TID=ELVIS-2777149) X-Call App shows at active Call if closed and opened wrong informations
- [ELVIS-2780875](https://elvis.harman.com/cgi-bin/ticket?TID=ELVIS-2780875) A-Call - manual A-Call - Turn vehicle on during A-Call
### Technical Improvements
- New runner.js used



## v3.20.0
### Features
- [MGUTEL-13979](https://asc.bmwgroup.net/mgujira/browse/MGUTEL-13979) Integrate new Textwerk delivery for all apps
### Bugfixes
- [ELVIS-2757857](https://elvis.harman.com/cgi-bin/ticket?TID=ELVIS-2757857) Clicking on BMW Accident Assistance sometimes opens Concierge
- [MGUTEL-14135](https://asc.bmwgroup.net/mgujira/browse/MGUTEL-14135) [x_call] No calls executed when message_handling app is not available
### Technical Improvements
- Removed ConnectionStatus 'SUSPENDED' because it is not available anymore in any interfaces



## v3.19.2
### Features
### Bugfixes
- [MGUTEL-14135](https://asc.bmwgroup.net/mgujira/browse/MGUTEL-14135) [x_call] No calls executed when message_handling app is not available
### Technical Improvements



## v3.19.1
### Features
- [MGUTEL-13785](https://asc.bmwgroup.net/mgujira/browse/MGUTEL-13785) x_call: Implement new shutdown handling
### Bugfixes
- [ELVIS-2753698](https://elvis.harman.com/cgi-bin/ticket?TID=ELVIS-2753698) requesting PAD mode failed
### Technical Improvements
- [MGUTEL-14084](https://asc.bmwgroup.net/mgujira/browse/MGUTEL-14084) Disable joynr persistency flag "publications"
- [MGUTEL-14088](https://asc.bmwgroup.net/mgujira/browse/MGUTEL-14088) Test subscription for poiCapacity



## v3.17.3
### Features
### Bugfixes
- [ELVIS-2729186](https://elvis.harman.com/cgi-bin/ticket?TID=ELVIS-2729186) src: Fixed that during a recall the TriggerReasonExt is the same as it was before
- [MGUTEL-13619](https://asc.bmwgroup.net/mgujira/browse/MGUTEL-13619) race condition when writeToFile is called in parallel
### Technical Improvements
- [MGUTEL-13657](https://asc.bmwgroup.net/mgujira/browse/MGUTEL-13657) update TelematicsConfig to v1.9.6



## v3.17.0
### Features
### Bugfixes
- [2729186](https://elvis.harman.com/cgi-bin/ticket?TID=2729186) After Failed ICall, try-again triggered XCall
### Technical Improvements
- [MGUTEL-13453](https://asc.bmwgroup.net/mgujira/browse/MGUTEL-13453) Update OAP-SDK to Version 17.0.1 (with Joynr 1.8.1)



## v3.16.0
### Features
### Bugfixes
- [2721781](https://elvis.harman.com/cgi-bin/ticket?TID=2721781) wrong display on HMI after ending the call with MFL
### Technical Improvements



## v3.15.0
### Features
- [MGUTEL-13133](https://asc.bmwgroup.net/mgujira/browse/MGUTEL-13133) Update OAP SDK version in 0719 x\_call
- [MGUTEL-13192](https://asc.bmwgroup.net/mgujira/browse/MGUTEL-13192) Use telematicsconfig fidl instead of local version
- [MGUTEL-12954](https://asc.bmwgroup.net/mgujira/browse/MGUTEL-12954) Disable/remove acall data-only and remove privacy flag
### Bugfixes
- [2695196](https://elvis.harman.com/cgi-bin/ticket?TID=2695196) Wrong display Title while xCall (no Submenu) is active
### Technical Improvements
- Updated Unit tests
