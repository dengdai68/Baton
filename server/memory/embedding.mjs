import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {Tokenizer} from '@huggingface/tokenizers';
import * as ort from 'onnxruntime-node';

let model;
async function loadModel() {
  const root = process.env.BATON_MEMORY_MODEL_HOME;
  const tokenizer = new Tokenizer(JSON.parse(await readFile(join(root, 'tokenizer.json'), 'utf8')), {});
  const session = await ort.InferenceSession.create(join(root, 'model.onnx'), {
    executionProviders: ['cpu'], intraOpNumThreads: 1, interOpNumThreads: 1
  });
  return {tokenizer, session};
}

export async function embed(text) {
  model ??= loadModel().catch(error => { model = undefined; throw error; });
  const {tokenizer, session} = await model;
  const {ids} = tokenizer.encode(text);
  if (ids.length > 512) ids.splice(511, ids.length - 512);
  const tensor = values => new ort.Tensor('int64', BigInt64Array.from(values, BigInt), [1, ids.length]);
  const inputs = {input_ids: tensor(ids), attention_mask: tensor(ids.map(() => 1))};
  if (session.inputNames.includes('token_type_ids')) inputs.token_type_ids = tensor(ids.map(() => 0));
  const outputs = await session.run(inputs);
  const {data, dims} = outputs[session.outputNames[0]];
  if (dims[2] !== 384 || dims[1] !== ids.length) throw new Error('记忆模型输出维度无效');
  // Each invocation embeds one unpadded string. Mean pooling followed by L2
  // normalization is equivalent to normalizing the sum of its token vectors.
  const vector = new Float32Array(384);
  for (let i = 0; i < data.length; i++) vector[i % 384] += data[i];
  const norm = Math.hypot(...vector);
  if (!norm) throw new Error('记忆模型输出为空');
  return vector.map(value => value / norm);
}
