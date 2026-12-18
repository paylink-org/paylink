# NetCo — excluded by team decision

NetCo (internet, daily CSV batch, no live inquiry) is **optional** in the
student brief and requirements pack (FR-15: at least ElectroCo, AquaCo,
TopUpNet; NetCo optional).

**Team decision:** NetCo adapter/batch integration is excluded from the
Phase 2 submission. The three required mock billers are implemented:
ElectroCo (signed v2, piasters), AquaCo (XML, full-bill), TopUpNet
(async callback, HMAC). The internet fee tier rule required by the pack
is implemented and tested even though the NetCo adapter is optional.

Adding NetCo later follows the HC8 seam: new adapter + catalog/fee config
in biller-integration only, no payment-core changes.
