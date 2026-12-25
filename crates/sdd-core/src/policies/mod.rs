//! 策略层：编译期内嵌 Policy 及其摘要。

pub mod digest;
pub mod resolver;

pub use resolver::{builtin_build_policies, PolicyBundle};

// 每次恢复行动也能取得完整的工作区与协作约束，无需在业务项目部署参考文件。
pub(crate) const SHARED_POLICY: &str = concat!(
    include_str!("../../../../assets/policies/workspace.md"),
    "\n",
    include_str!("../../../../assets/policies/collaboration.md"),
);
