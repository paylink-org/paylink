import { AquaCoMock } from './aquaco/aquaco.mock.js';
import { ElectroCoMock } from './electroco/electroco.mock.js';
import { TopUpNetMock } from './topupnet/topupnet.mock.js';

const port = (name: string, fallback: number): number =>
  Number(process.env[name] ?? fallback);

const electroCo = new ElectroCoMock({
  signingSecret: process.env.ELECTROCO_SIGNING_SECRET ?? 'electroco-dev-secret',
});
const aquaCo = new AquaCoMock();
const topUpNet = new TopUpNetMock({
  callbackSecret: process.env.TOPUPNET_CALLBACK_SECRET ?? 'topupnet-dev-secret',
});

const started = await Promise.all([
  electroCo.listen(port('ELECTROCO_PORT', 4101)),
  aquaCo.listen(port('AQUACO_PORT', 4102)),
  topUpNet.listen(port('TOPUPNET_PORT', 4103)),
]);
console.log(
  `Mock billers listening: ElectroCo :${started[0]}, AquaCo :${started[1]}, TopUpNet :${started[2]}`,
);

const shutdown = async () => {
  await Promise.all([electroCo.close(), aquaCo.close(), topUpNet.close()]);
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
