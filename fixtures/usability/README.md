# 运费计算回归样例

`shipping_fee` 接受整数元订单金额。0、99 元收取 10 元，100、101 元免运费，-1 元抛出 `ValueError`。样例只依赖 Python 标准库。

## 只验证已完成的业务代码

在仓库根目录执行：

```bash
python3 -B -m unittest discover -s fixtures/usability -v
```

[两个测试](test_shipping.py)覆盖这五个输入。它们检查[运费实现](shipping.py)，不经过插件，也不证明执行过先失败后通过的开发过程。

## 复跑插件流程

在仓库根目录执行：

```bash
npm --prefix plugins/dsh run build
npm --prefix plugins/dsh test
```

[插件测试](../../plugins/dsh/test/plugin.test.js)在独立临时 Git 项目中调用随包程序。先只放入测试，按计划执行 `python3 -m unittest -v`，确认缺少实现导致失败；再放入实现，以同样参数复跑并核对结果。Windows 测试使用 `python`。上面的独立业务检查命令不能替换计划要求的参数。

[规格结果](spec.json)和[计划结果](plan.json)是固定的协议样例，不是用户需要维护的项目状态。真实会话验收要从没有这两个 Python 文件的基线开始，不能把样例结果当作模型独立完成的证据。详见[插件回归说明](../../docs/usability.md)和[插件使用说明](../../plugins/dsh/README.md)。
