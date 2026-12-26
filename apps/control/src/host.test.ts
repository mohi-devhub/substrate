import {
  type DescribeInstancesCommand,
  type DescribeInstancesCommandOutput,
  EC2Client,
} from '@aws-sdk/client-ec2'
import { expect, spyOn, test } from 'bun:test'
import { createHostReader } from './host.ts'

const ec2: {
  send(command: DescribeInstancesCommand): Promise<DescribeInstancesCommandOutput>
} = EC2Client.prototype

const response: DescribeInstancesCommandOutput = {
  $metadata: {},
  Reservations: [{ Instances: [{ InstanceId: 'i-1', State: { Name: 'running' } }] }],
}

test('concurrent host reads share each refresh and cache from completion', async () => {
  using now = spyOn(Date, 'now').mockReturnValue(0)
  using send = spyOn(ec2, 'send').mockResolvedValue(response)
  const read = createHostReader('i-1', 'ap-south-1', 5000)
  const requests = Array.from({ length: 100 }, () => read())
  now.mockReturnValue(1000)
  const results = await Promise.all(requests)
  expect(results.every((host) => host.configured && host.instanceId === 'i-1')).toBe(true)
  expect(send).toHaveBeenCalledTimes(1)

  now.mockReturnValue(5999)
  await read()
  expect(send).toHaveBeenCalledTimes(1)

  now.mockReturnValue(6000)
  await Promise.all([read(), read()])
  expect(send).toHaveBeenCalledTimes(2)
})

test('a failed request reaches every waiter and the next read retries', async () => {
  using send = spyOn(ec2, 'send')
    .mockRejectedValueOnce(new Error('EC2 unavailable'))
    .mockResolvedValue(response)
  const read = createHostReader('i-1', 'ap-south-1')
  const results = await Promise.allSettled([read(), read()])
  expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected'])
  expect(send).toHaveBeenCalledTimes(1)
  expect(await read()).toMatchObject({ configured: true, instanceId: 'i-1' })
  expect(send).toHaveBeenCalledTimes(2)
})
